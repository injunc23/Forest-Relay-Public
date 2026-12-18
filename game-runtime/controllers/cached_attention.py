"""Incremental inference for the causal waypoint transformers."""

import torch
from torch import nn
from torch.nn import functional as F
from protomotions.agents.peft.adapters import TransformerLayerWithDoRA, TransformerLayerWithLoRA


class CachedPrior:
    def __init__(self, prior):
        self.prior = prior
        self.layers = []
        self.norm = getattr(prior._transformer, "norm", None)
        for wrapped in prior._transformer.layers:
            adapter = wrapped if isinstance(wrapped, (TransformerLayerWithLoRA, TransformerLayerWithDoRA)) else None
            layer = wrapped.transformer_layer if adapter is not None else wrapped
            if not isinstance(layer, nn.TransformerEncoderLayer) or layer.training or layer.norm_first:
                raise RuntimeError("Cached attention requires a post-norm TransformerEncoderLayer in eval mode.")
            attention = layer.self_attn
            if (not attention.batch_first or attention.in_proj_weight is None or
                    attention.bias_k is not None or attention.bias_v is not None or attention.add_zero_attn):
                raise RuntimeError("Cached attention requires batch-first attention with a joint QKV projection.")
            fused_activation = (
                torch.backends.mha.get_fastpath_enabled() and not attention.num_heads % 2
                and attention.in_proj_bias is not None and layer.linear1.bias is not None
                and layer.norm1.eps == layer.norm2.eps and layer.activation_relu_or_gelu
            )
            self.layers.append((layer, adapter, fused_activation))

    def begin(self, context, task_c):
        state = []
        for layer, adapter, _ in self.layers:
            attention = layer.self_attn
            shape = (context.shape[0], attention.num_heads, self.prior.num_tokens, attention.head_dim)
            gates = None if adapter is None else (adapter.gamma(task_c), adapter.beta(task_c))
            state.append((context.new_empty(shape), context.new_empty(shape), gates))
        return state

    def next_logits(self, context, token, position, state):
        x = context.unsqueeze(1) if token is None else self.prior.encode_tokens(token)
        x = x + self.prior._pos_emb[:, position:position + 1]
        for (layer, adapter, fused_activation), (key_cache, value_cache, gates) in zip(self.layers, state):
            attention = layer.self_attn
            head_shape = (x.shape[0], 1, attention.num_heads, attention.head_dim)
            projected = F.linear(x, attention.in_proj_weight, attention.in_proj_bias)
            query, key, value = (part.reshape(head_shape).transpose(1, 2) for part in projected.chunk(3, dim=-1))
            key_cache[:, :, position:position + 1].copy_(key)
            value_cache[:, :, position:position + 1].copy_(value)
            attended = F.scaled_dot_product_attention(
                query, key_cache[:, :, :position + 1], value_cache[:, :, :position + 1],
            ).reshape_as(x)
            attended = attention.out_proj(attended)
            hidden = layer.norm1(x + attended)
            if fused_activation:
                feedforward = torch._addmm_activation(
                    layer.linear1.bias, hidden[:, 0], layer.linear1.weight.t(), use_gelu=fused_activation == 2,
                ).unsqueeze(1)
            else:
                feedforward = layer.activation(layer.linear1(hidden))
            hidden = layer.norm2(hidden + layer.linear2(feedforward))
            if adapter is not None:
                residual = adapter.lora(x, *gates)
                if isinstance(adapter, TransformerLayerWithDoRA):
                    residual = adapter.m * (residual / (residual.norm(p=2, dim=-1, keepdim=True) + 1e-6))
                hidden = hidden + residual
            x = hidden
        if self.norm is not None:
            x = self.norm(x)
        return self.prior.decode_logits(x[:, -1])
