"""Expand the flat-ground adapter to take a terrain heightmap."""

import logging

import torch
from examples.experiments.gpc import target_prior_peft
from protomotions.agents.common.config import ObsProcessorConfig
from protomotions.agents.peft.prior_agent import DiscretePriorPEFTRLFTAgent
from protomotions.agents.peft.utils.adapter_state import reference_state_from_policy_state
from protomotions.envs.mdp_component import MdpComponent
from protomotions.envs.obs.terrain import compute_terrain_height_map

import gpc_paper_target_experiment
from target_terrain_condition import TargetTerrainEncoderConfig


log = logging.getLogger(__name__)
GOAL_FEATURES = 2
TERRAIN_FEATURES = 32

configure_robot_and_simulator = target_prior_peft.configure_robot_and_simulator
scene_lib_config = target_prior_peft.scene_lib_config
motion_lib_config = target_prior_peft.motion_lib_config
additional_experiment_arguments = gpc_paper_target_experiment.additional_experiment_arguments


def env_config(robot, args):
    config = target_prior_peft.env_config(robot, args)
    config.observation_components["terrain_height"] = MdpComponent.from_kernel(
        compute_terrain_height_map,
    )
    return config


def agent_config(robot, env, args):
    config = target_prior_peft.agent_config(robot, env, args)
    config._target_ = "gpc_obstacle_experiment.ObstacleTargetAgent"
    actor = config.model.actor
    actor.peft.rank = 64
    actor.peft.alpha = 128
    # Keep the flat checkpoint's original goal processor and normalization.
    model = actor.peft.model
    goal_condition = actor.peft.condition_key
    actor.peft.condition_key = "terrain_task_cond"
    actor.in_keys = ["task_obs", "terrain_height"]
    model.in_keys = list(actor.in_keys)
    model.out_keys = [actor.peft.condition_key]
    model.models.extend([
        TargetTerrainEncoderConfig(),
        ObsProcessorConfig(
            in_keys=[goal_condition, "terrain_features"],
            out_keys=[actor.peft.condition_key],
            normalize_obs=False,
        ),
    ])
    config.evaluator.eval_metrics_every = None
    return config


class ObstacleTargetAgent(DiscretePriorPEFTRLFTAgent):
    def _load_model_state_dict(self, model_state):
        # Only flat-ground checkpoints need a new height encoder.
        if "actor_peft_model.models.0.norm.running_obs_norm.mean" not in model_state:
            return super()._load_model_state_dict(model_state)
        if "actor_peft_model.models.1.encoder.0.weight" in model_state:
            return super()._load_model_state_dict(model_state)

        templates = self.model._actor.adapter_state_dict()
        templates.update(reference_state_from_policy_state(templates))
        expanded = dict(model_state)
        for key, template in templates.items():
            if "_peft_model.models.1.encoder." in key:
                expanded[key] = template
                continue
            old = model_state[key]
            if old.shape == template.shape:
                continue
            if key.endswith((".gamma.weight", ".beta.weight")):
                zeros = old.new_zeros((old.shape[0], TERRAIN_FEATURES))
                expanded[key] = torch.cat((old[:, :GOAL_FEATURES], zeros, old[:, GOAL_FEATURES:]), dim=1)
            elif "_input_norm.running_obs_norm." in key:
                fill = 1.0 if key.endswith(".var") else 0.0
                values = old.new_full((TERRAIN_FEATURES,), fill)
                expanded[key] = torch.cat((old[:GOAL_FEATURES], values, old[GOAL_FEATURES:]))
            else:
                raise ValueError(f"Unexpected shape change in flat adapter key {key}.")
            if expanded[key].shape != template.shape:
                raise ValueError(f"Unexpected expanded shape for {key}.")

        result = super()._load_model_state_dict(expanded)
        self._flat_adapter_state = model_state
        log.info("Loaded the flat adapter and its original frozen sampling reference.")
        return result

    @torch.no_grad()
    def _before_fit(self):
        actor = self.model._actor
        if not actor.reference_ready:
            raise ValueError("Supply a trained flat adapter with its saved sampling reference.")
        flat_state = self.__dict__.pop("_flat_adapter_state", None)
        if flat_state is None:
            return

        actor.eval()
        obs = self.obs_dict_to_tensordict(self.env.get_obs())[:4].clone()
        adapted = actor.prior_with_peft
        tokens = torch.zeros((4, adapted.base_prior.num_tokens), dtype=torch.long, device=self.device)
        obs["terrain_height"].zero_()
        initial = actor.build_prior_input(obs, tokens=tokens)
        obs["terrain_height"][..., ::2] = 1.36
        raised = actor.build_prior_input(obs, tokens=tokens)
        self._verify_flat_logits(
            adapted.base_prior, adapted, "base_prior", initial, raised, flat_state,
        )
        self._verify_flat_logits(
            adapted.reference_prior, adapted.forward_prior, "reference_prior", initial, raised, flat_state,
        )
        log.info("Verified flat checkpoint logits for the expanded adapter and frozen reference.")

    @staticmethod
    def _verify_flat_logits(prior, forward, prior_name, initial, raised, flat_state):
        expected = forward(initial)
        torch.testing.assert_close(forward(raised), expected)

        def apply_flat_projection(args, weight, bias):
            (cond,) = args
            flat_cond = torch.cat(
                (cond[:, :GOAL_FEATURES], cond[:, GOAL_FEATURES + TERRAIN_FEATURES:]), dim=-1,
            )
            return torch.nn.functional.linear(flat_cond, weight, bias)

        hooks = []
        try:
            for index, layer in enumerate(prior._transformer.layers):
                for name in ("gamma", "beta"):
                    prefix = f"prior_with_peft.{prior_name}._transformer.layers.{index}.{name}"
                    weight = flat_state[f"{prefix}.weight"].to(layer.m.device)
                    bias = flat_state[f"{prefix}.bias"].to(layer.m.device)
                    hook = getattr(layer, name).register_forward_hook(
                        lambda _module, args, _output, w=weight, b=bias: apply_flat_projection(args, w, b)
                    )
                    hooks.append(hook)
            torch.testing.assert_close(expected, forward(initial), atol=1e-4, rtol=1e-5)
        finally:
            for hook in hooks:
                hook.remove()
