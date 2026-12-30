"""Run the fine-tuned prior and its frozen reference as one batch.

Both read the same base weights and differ only in their adapters, input normalizers and context. Run
separately, a single-observation step streams those weights from GPU memory twice.
"""
import torch
from controllers.cached_attention import CachedPrior
from protomotions.agents.peft.adapters import TransformerLayerWithDoRA
from torch.nn import functional as F


class PairedPrior:
    def __init__(self, prior, reference):
        # CachedPrior checks that every layer is one it can cache.
        self.prior, self.layers, reference_layers = prior, CachedPrior(prior).layers, CachedPrior(reference).layers
        self.reference_adapters = [adapter for _, adapter, _ in reference_layers]
        shared = [(prior._pos_emb, reference._pos_emb)]
        pairs = [(prior._token_encoder, reference._token_encoder), (prior._output_head, reference._output_head)]
        pairs += [(a[0], b[0]) for a, b in zip(self.layers, reference_layers, strict=True)]
        for a, b in pairs:
            shared += zip(a.parameters(), b.parameters(), strict=True)
        if not all(torch.equal(a, b) for a, b in shared):
            raise RuntimeError("The prior and its reference must share their base weights.")
        if any(a is None for a in (*self.reference_adapters, *(adapter for _, adapter, _ in self.layers))):
            raise RuntimeError("Every layer needs an adapter.")
        if getattr(prior._transformer, "norm", None) is not None:
            raise RuntimeError("A final transformer norm is not supported.")
        linear = [m for m in prior._token_encoder.modules() if isinstance(m, torch.nn.Linear)]
        if len(linear) != 1 or linear[0].in_features != prior.vocab_size:
            raise RuntimeError("The token encoder must be one linear layer over one-hot tokens.")
        self.embedding = linear[0]

    def begin(self, context, task_c, reference_context, reference_task_c):
        self.context = torch.cat((context, reference_context))
        state = []
        for (layer, adapter, _), reference in zip(self.layers, self.reference_adapters, strict=True):
            attention = layer.self_attn
            shape = (self.context.shape[0], attention.num_heads, self.prior.num_tokens, attention.head_dim)
            gates = [(a.gamma(c), a.beta(c)) for a, c in ((adapter, task_c), (reference, reference_task_c))]
            state.append((context.new_empty(shape), context.new_empty(shape), gates))
        return state

    def next_logits(self, token, position, state):
        """Logits of the fine-tuned prior and of the reference."""
        if token is None:
            x = self.context.unsqueeze(1)
        else:
            # A one-hot vector times a matrix is a lookup. The multiplication would read all 60M weights.
            embedded = self.embedding.weight.t()[token[:, 0]] + self.embedding.bias
            x = torch.cat((embedded, embedded)).unsqueeze(1)
        x = x + self.prior._pos_emb[:, position:position + 1]
        for (layer, adapter, fused), reference, (keys, values, gates) in zip(
                self.layers, self.reference_adapters, state, strict=True):
            attention = layer.self_attn
            head_shape = (x.shape[0], 1, attention.num_heads, attention.head_dim)
            projected = F.linear(x, attention.in_proj_weight, attention.in_proj_bias)
            query, key, value = (part.reshape(head_shape).transpose(1, 2) for part in projected.chunk(3, dim=-1))
            keys[:, :, position:position + 1].copy_(key)
            values[:, :, position:position + 1].copy_(value)
            attended = F.scaled_dot_product_attention(query, keys[:, :, :position + 1], values[:, :, :position + 1])
            hidden = layer.norm1(x + attention.out_proj(attended.reshape_as(x)))
            if fused:
                feedforward = torch._addmm_activation(
                    layer.linear1.bias, hidden[:, 0], layer.linear1.weight.t(), use_gelu=fused == 2).unsqueeze(1)
            else:
                feedforward = layer.activation(layer.linear1(hidden))
            hidden = layer.norm2(hidden + layer.linear2(feedforward))
            residuals = []
            for a, part, gate in zip((adapter, reference), x.chunk(2), gates, strict=True):
                residual = a.lora(part, *gate)
                if isinstance(a, TransformerLayerWithDoRA):
                    residual = a.m * (residual / (residual.norm(p=2, dim=-1, keepdim=True) + 1e-6))
                residuals.append(residual)
            x = hidden + torch.cat(residuals)
        return self.prior.decode_logits(x[:, -1]).chunk(2)
