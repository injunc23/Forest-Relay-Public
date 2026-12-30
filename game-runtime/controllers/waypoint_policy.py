"""Capture the fixed-size, single-player GPC target policy for CUDA replay."""

import logging

import torch
from protomotions.agents.common.autoregressive import _top_p_keep_mask


class WaypointPolicy:
    @torch.no_grad()
    def __init__(self, actor, observations, *, cache_attention=False):
        self.cached_priors = None
        self.paired = None
        if not cache_attention:
            from controllers.paired_prior import PairedPrior

            wrapped = actor.prior_with_peft
            try:
                self.paired = PairedPrior(wrapped.base_prior, wrapped.reference_prior)
            except RuntimeError as error:
                logging.getLogger(__name__).warning("Running the prior and its reference separately: %s", error)
        if cache_attention:
            from controllers.cached_attention import CachedPrior

            wrapped = actor.prior_with_peft
            self.cached_priors = (CachedPrior(wrapped.base_prior), CachedPrior(wrapped.reference_prior))
        self.inputs = observations.clone()
        self.graph = torch.cuda.CUDAGraph()
        stream = torch.cuda.Stream(device=self.inputs.device)
        stream.wait_stream(torch.cuda.current_stream())
        with torch.cuda.stream(stream):
            for _ in range(3):
                self._action(actor)
        torch.cuda.current_stream().wait_stream(stream)
        with torch.cuda.graph(self.graph, stream=stream):
            self.output = self._action(actor)

    def _action(self, actor):
        observations = self.inputs.clone(recurse=False)
        wrapped = actor.prior_with_peft
        inputs = actor.build_prior_input(observations)
        prior = wrapped.base_prior
        reference = wrapped.reference_prior
        context = wrapped._context_embedding(inputs)
        reference_context = wrapped._context_embedding(inputs, prior=reference)
        kwargs = wrapped._task_transformer_kwargs(inputs)
        reference_kwargs = wrapped._reference_task_transformer_kwargs(inputs)
        if self.cached_priors is not None:
            cached, cached_reference = self.cached_priors
            cache = cached.begin(context, kwargs["task_c"])
            reference_cache = cached_reference.begin(reference_context, reference_kwargs["task_c"])
        elif self.paired is not None:
            state = self.paired.begin(context, kwargs["task_c"], reference_context, reference_kwargs["task_c"])
        token = None
        tokens = None
        for position in range(prior.num_tokens):
            if self.paired is not None:
                logits, reference_logits = self.paired.next_logits(token, position, state)
            elif self.cached_priors is None:
                logits = prior.next_logits_from_context(context, tokens, transformer_kwargs=kwargs)
                reference_logits = reference.next_logits_from_context(
                    reference_context, tokens, transformer_kwargs=reference_kwargs,
                )
            else:
                logits = cached.next_logits(context, token, position, cache)
                reference_logits = cached_reference.next_logits(reference_context, token, position, reference_cache)

            reference_probs = reference_logits.softmax(-1)
            keep = _top_p_keep_mask(reference_probs, wrapped.prior_top_p)
            probs = (logits / wrapped.temperature).softmax(-1) * keep
            weights = torch.where(probs.sum(-1, keepdim=True) < 1e-3, reference_probs * keep, probs)
            token = torch.multinomial(weights, 1)
            tokens = token if tokens is None else torch.cat((tokens, token), dim=1)
        codes = actor.fsq_indices_to_codes(actor.prior_tokens_to_fsq_indices(tokens))
        return actor._decode(observations, codes)

    def __call__(self, observations):
        for key, buf in self.inputs.items():
            buf.copy_(observations[key])
        self.graph.replay()
        return self.output
