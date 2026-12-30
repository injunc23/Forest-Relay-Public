"""Run Forest Relay and its controller on this computer."""

import argparse
import asyncio
from collections.abc import Callable
from contextlib import suppress
from dataclasses import replace
import json
import logging
import os
from pathlib import Path
import re
from time import perf_counter
from urllib.parse import urlsplit

from aiohttp import web

from adapters.pose_adapter import pose_message
from controllers.base_controller import BaseController, Control
from controllers.synthetic_controller import SyntheticController
from protocol import Command, Goal, Reset, Stop, parse_message

HZ = 30
INPUT_TIMEOUT = 0.3
API = "/api/controller"
LOG = logging.getLogger(__name__)


class GameSession:
    def __init__(self, controller: BaseController, kind: str, now: float):
        self.controller = controller
        self.kind = kind
        self.started = now
        self.changed = asyncio.Event()  # set when latest has something new to send
        self.session = self.sequence = self.goal_sequence = 0
        self.active = self.jump_pending = False
        self.command = Control()
        self.last_command = -float("inf")
        self.latest = None
        self.goal_error = None

    def receive(self, message: Reset | Command | Goal | Stop, now: float) -> dict | None:
        if isinstance(message, Reset):
            if message.session <= self.session:
                return None
            if message.physics:
                self.controller.reset_physics(message.pose)
            else:
                self.controller.reset(message.pose)
            self.session, self.sequence, self.goal_sequence = message.session, 0, 0
            self.active, self.jump_pending = True, False
            self.command, self.last_command = Control(), -float("inf")
            self.latest = self.goal_error = None
            return None

        if not self.active or message.session != self.session:
            return None
        if isinstance(message, Command) and message.sequence > self.sequence:
            self.sequence, self.command = message.sequence, message.control
            self.jump_pending |= self.command.jump
            self.last_command = now
        elif isinstance(message, Goal) and message.sequence > self.goal_sequence:
            self.goal_sequence = message.sequence
            response = {"type": "goal", "session": self.session, "sequence": self.goal_sequence}
            try:
                response["position"] = self.controller.set_goal(message.position)
                self.goal_error = None
            except ValueError as error:
                response["message"] = str(error)
            return response
        elif isinstance(message, Stop):
            self.active = False
            self.latest = None
        return None

    def tick(self, now):
        control = (replace(self.command, jump=self.jump_pending)
                   if now - self.last_command <= INPUT_TIMEOUT else Control())
        self.jump_pending = False
        try:
            pose = self.controller.step(1 / HZ, control)
            self.latest = pose_message(pose, self.session, self.sequence, now - self.started)
            if pose.goal_error:
                self.goal_error = pose.goal_error
            if self.kind != "synthetic":
                self.latest["controller"] = self.kind
        except (RuntimeError, ValueError):
            LOG.exception("Controller failed during simulation")
            self.active = False
            self.latest = {"type": "error", "session": self.session, "message": "The simulation failed."}
        self.changed.set()


def create_app(build: Path, factory: Callable[[], BaseController], kind: str) -> web.Application:
    app = web.Application()
    sessions, sockets = set(), set()

    async def simulate(_app):
        clock = asyncio.get_running_loop().time

        async def tick():
            deadline = clock()
            while True:
                # Let ready messages through between physics steps that miss their deadline.
                await asyncio.sleep(max(0.001, deadline - clock()))
                now = clock()
                for session in list(sessions):
                    if session.active:
                        session.tick(now)
                deadline = max(deadline + 1 / HZ, clock())

        task = asyncio.create_task(tick())
        try:
            yield
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def deliver(socket, session):
        """Push each new pose. A slow connection skips to the latest one."""
        with suppress(ConnectionError):
            while True:
                await session.changed.wait()
                session.changed.clear()
                latest = session.latest
                if latest is None:
                    continue
                if session.goal_error and latest["type"] == "pose":
                    latest = {**latest, "goalError": session.goal_error}
                    session.goal_error = None
                await socket.send_str(json.dumps(latest, allow_nan=False))

    async def play(request):
        # Browsers let any website open a WebSocket to this computer.
        origin = request.headers.get("Origin")
        if origin is not None and urlsplit(origin).netloc != request.host:
            raise web.HTTPForbidden()
        socket = web.WebSocketResponse(heartbeat=10, max_msg_size=8192)
        await socket.prepare(request)
        sockets.add(socket)
        session = delivery = None
        try:
            await socket.send_json({"type": "controller", "controller": kind})
            async for frame in socket:
                number = None
                try:
                    raw = json.loads(frame.data)
                    if raw == {"type": "ping"}:
                        await socket.send_json({"type": "pong"})
                        continue
                    message = parse_message(raw)
                    number = message.session
                    now = asyncio.get_running_loop().time()
                    if isinstance(message, Reset):
                        if kind != "synthetic" and any(s.active and s is not session for s in sessions):
                            raise ValueError("The simulator is in use in another tab.")
                        if session is None:
                            session = GameSession(factory(), kind, now)
                            sessions.add(session)
                            delivery = asyncio.create_task(deliver(socket, session))
                    if session is not None:
                        reply = session.receive(message, now)
                        if reply is not None:
                            await socket.send_json(reply)
                except (ValueError, TypeError, RuntimeError) as error:
                    await socket.send_json({"type": "error", "session": number, "message": str(error)})
        except ConnectionError:
            pass
        finally:
            sockets.discard(socket)
            sessions.discard(session)
            if delivery is not None:
                delivery.cancel()
        return socket

    async def close_sockets(_app):
        # Open tabs would otherwise hold up shutdown.
        for socket in list(sockets):
            await socket.close()

    async def index(_request):
        return web.FileResponse(build / "index.html", headers={"Cache-Control": "no-cache"})

    app.cleanup_ctx.append(simulate)
    app.on_shutdown.append(close_sockets)
    app.router.add_get(API, play)
    app.router.add_get("/", index)
    app.router.add_static("/", build)
    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default=os.environ.get("CONTROLLER_PORT", "5173"), type=int)
    parser.add_argument("--controller", choices=["synthetic", "gpc"], default="synthetic")
    parser.add_argument("--gpu", help="Single CUDA device index or GPU UUID")
    parser.add_argument("--gpc-checkpoint", type=Path)
    parser.add_argument("--gpc-motion-file", type=Path)
    parser.add_argument("--gpc-prior", type=Path, help="Override the base prior used by a PEFT checkpoint")
    parser.add_argument("--gpc-smoke-steps", type=int, default=0, help="Step the policy headlessly and exit")
    parser.add_argument("--benchmark-kv-cache", action="store_true",
                        help="Use per-update attention caches in the learned waypoint policy")
    args = parser.parse_args()
    build = Path(__file__).resolve().parents[1] / "frontend" / "dist"
    if not args.gpc_smoke_steps and not (build / "index.html").is_file():
        parser.error("Build the frontend with npm run build, or start the game with ./play.sh.")
    gpc = None
    kind = args.controller
    if args.benchmark_kv_cache and kind != "gpc":
        parser.error("Attention caching requires --controller gpc.")
    if args.controller == "gpc":
        if args.gpc_checkpoint is None or args.gpc_motion_file is None:
            parser.error("--controller gpc requires --gpc-checkpoint and --gpc-motion-file.")
        if args.gpc_smoke_steps < 0:
            parser.error("--gpc-smoke-steps must be nonnegative.")
        if args.gpu is not None:
            os.environ["CUDA_VISIBLE_DEVICES"] = args.gpu
        if not re.fullmatch(r"\d+|GPU-[0-9a-fA-F-]+", os.environ.get("CUDA_VISIBLE_DEVICES", "0")):
            parser.error("Select one GPU with --gpu or CUDA_VISIBLE_DEVICES.")
        from controllers.gpc_controller import GPCController

        try:
            gpc = GPCController(
                args.gpc_checkpoint.resolve(), args.gpc_motion_file.resolve(),
                args.gpc_prior.resolve() if args.gpc_prior is not None else None,
                cache_attention=args.benchmark_kv_cache,
            )
        except (ImportError, OSError, RuntimeError, ValueError) as error:
            parser.exit(1, f"Could not initialize GPC: {error}\n")
        kind = "gpc_learned"
    try:
        if gpc is not None:
            from adapters.coordinate_conversion import heading_quaternion
            from controllers.base_controller import Pose
            from world import WORLD

            gpc.reset(Pose(tuple(WORLD["spawn"]), heading_quaternion(0)))
            x, _, z = WORLD["spawn"]
            gpc.set_goal((x, z + 1))
            started = perf_counter()
            steps = args.gpc_smoke_steps or 2
            for _ in range(steps):
                pose = gpc.step(1 / HZ, Control())
            if args.gpc_smoke_steps:
                rate = steps / (perf_counter() - started)
                print(f"{kind}: {steps} steps at {rate:.1f} Hz, position {pose.root_position}, {len(pose.joints)} joints")
        if gpc is None or not args.gpc_smoke_steps:
            factory = (lambda: gpc) if gpc is not None else SyntheticController
            logging.basicConfig(level=logging.INFO)
            web.run_app(create_app(build, factory, kind), host="127.0.0.1", port=args.port,
                        access_log=None, print=lambda line: print(line, flush=True))
    except KeyboardInterrupt:
        pass
    except OSError as error:
        parser.exit(1, f"Could not open the local game: {error}\n")
    finally:
        if gpc is not None:
            gpc.close()
