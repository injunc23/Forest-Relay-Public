"""Flat-ground GPC target reaching with the paper's Appendix D settings."""

import logging

import torch
from examples.experiments.gpc import target_prior_peft
from protomotions.agents.peft.prior_agent import DiscretePriorPEFTRLFTAgent
from protomotions.envs.mdp_component import MdpComponent
from protomotions.envs.rewards.task import compute_target_rew

configure_robot_and_simulator = target_prior_peft.configure_robot_and_simulator
terrain_config = target_prior_peft.terrain_config
scene_lib_config = target_prior_peft.scene_lib_config
motion_lib_config = target_prior_peft.motion_lib_config


def additional_experiment_arguments(parser):
    parser.add_argument("--prior-checkpoint", required=True)


def env_config(robot, args):
    config = target_prior_peft.env_config(robot, args)
    target = config.control_components["target"]
    target.tar_proximity_threshold = 0.5
    target.command_source.tar_change_time_min = 6.0
    return config


def agent_config(robot, env, args):
    config = target_prior_peft.agent_config(robot, env, args)
    config._target_ = "gpc_paper_target_experiment.PaperTargetAgent"
    config.model.actor.peft.rank = 64
    config.model.actor.peft.alpha = 128
    config.evaluator.max_eval_steps = 180
    config.evaluator.metric_components["target_reward"] = MdpComponent.from_kernel(
        compute_target_rew, pos_err_scale=0.42,
    )
    return config


class PaperTargetAgent(DiscretePriorPEFTRLFTAgent):
    @torch.no_grad()
    def _before_fit(self):
        if getattr(self, "_peft_resumed", False):
            super()._before_fit()
            return

        actor = self.model._actor
        adapted = actor.prior_with_peft
        prior = adapted.base_prior
        transformer = prior._transformer
        layers = transformer.layers
        for layer in layers:
            layer.lora.B.zero_()
        super()._before_fit()

        # With zeroed LoRA weights, both paths should match the bare prior.
        obs = self.obs_dict_to_tensordict(self.env.get_obs())[:1]
        token_ids = torch.zeros((1, prior.num_tokens), dtype=torch.long, device=self.device)
        inputs = actor.build_prior_input(obs, tokens=token_ids)
        context = adapted._context_embedding(inputs)
        transformer.layers = torch.nn.ModuleList(layer.transformer_layer for layer in layers)
        try:
            prior_logits = prior.forward_from_tokens(context, inputs["tokens"])
        finally:
            transformer.layers = layers
        torch.testing.assert_close(adapted(inputs), prior_logits)
        torch.testing.assert_close(adapted.forward_prior(inputs), prior_logits)
        logging.getLogger(__name__).info("Initial adapter and reference logits match the prior.")
