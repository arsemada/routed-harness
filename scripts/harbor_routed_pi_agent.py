"""Harbor Pi agent that loads the routed-harness extension inside the task container.

Pi 1.10.0 reads ``$PI_CODING_AGENT_DIR/extensions`` and ``$HOME/.pi/agent/extensions``.
This subclass uploads ``plugin/`` and ``policy/`` to both places and puts
``GEMINI_API_KEY`` and ``NVIDIA_API_KEY`` on the ``pi`` process.
"""

from __future__ import annotations

import shlex
from pathlib import Path

from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment

_REMOTE_CONFIG_DIR = "/tmp/harbor-pi-agent"
_REMOTE_EXTENSIONS = f"{_REMOTE_CONFIG_DIR}/extensions"
_EXTENSION_PACKAGE = f"{_REMOTE_EXTENSIONS}/routed-harness"
_POLICY_DIR = f"{_REMOTE_EXTENSIONS}/policy"


class RoutedPi(Pi):
    """Pi with the Week 1 routing plugin installed for Configuration Best."""

    def _repo_root(self) -> Path:
        return Path(__file__).resolve().parents[1]

    def _dotenv_value(self, key: str) -> str | None:
        file = self._repo_root() / ".env"
        if not file.is_file():
            return None
        for line in file.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in stripped:
                continue
            name, value = stripped.split("=", 1)
            if name.strip() != key:
                continue
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
                value = value[1:-1]
            return value or None
        return None

    async def _upload_routed_harness(self, environment: BaseEnvironment) -> None:
        root = self._repo_root()
        plugin = root / "plugin"
        policy = root / "policy"
        if not (plugin / "index.mjs").is_file():
            raise FileNotFoundError(f"Missing routing plugin at {plugin / 'index.mjs'}")
        if not (policy / "routing-policy.json").is_file():
            raise FileNotFoundError(f"Missing routing policy at {policy / 'routing-policy.json'}")

        remote_ext = shlex.quote(_REMOTE_EXTENSIONS)
        await self.exec_as_agent(
            environment,
            command=f"mkdir -p {remote_ext}/routed-harness {remote_ext}/policy",
        )
        await environment.upload_dir(plugin, _EXTENSION_PACKAGE)
        await environment.upload_dir(policy, _POLICY_DIR)
        await self.exec_as_root(
            environment,
            command=(
                f"chmod -R a+rX {shlex.quote(_REMOTE_CONFIG_DIR)} && "
                "find "
                f"{shlex.quote(_REMOTE_EXTENSIONS)} -type f "
                "\\( -name '*.mjs' -o -name '*.json' \\) "
                "-exec sed -i 's/\\r$//' {} +"
            ),
        )
        await self.exec_as_agent(
            environment,
            command=(
                'mkdir -p "$HOME/.pi/agent/extensions" && '
                f"cp -a {shlex.quote(_EXTENSION_PACKAGE)} "
                '"$HOME/.pi/agent/extensions/routed-harness" && '
                f"cp -a {shlex.quote(_POLICY_DIR)} "
                '"$HOME/.pi/agent/extensions/policy"'
            ),
        )

    async def run(self, instruction: str, environment: BaseEnvironment, context) -> None:
        await self._upload_routed_harness(environment)
        await super().run(instruction, environment, context)

    async def exec_as_agent(
        self,
        environment: BaseEnvironment,
        command: str,
        env: dict[str, str] | None = None,
        cwd: str | None = None,
        timeout_sec: int | None = None,
    ):
        if "pi --print" in command:
            merged = dict(env or {})
            for key in ("GEMINI_API_KEY", "NVIDIA_API_KEY"):
                value = self._get_env(key) or self._dotenv_value(key)
                if value:
                    merged[key] = value
            trace_dir = self.environment_logs_dir.as_posix()
            merged["ROUTED_HARNESS_TRACE_DIR"] = trace_dir
            merged["ROUTED_HARNESS_TRACE_FILE"] = "routing.jsonl"
            merged["ROUTED_HARNESS_STATE_FILE"] = f"{trace_dir}/session-state.json"
            env = merged
            if "PI_CODING_AGENT_DIR=" not in command:
                command = command.replace(
                    "pi --print",
                    f"PI_CODING_AGENT_DIR={shlex.quote(_REMOTE_CONFIG_DIR)} pi --print",
                    1,
                )
        return await super().exec_as_agent(
            environment,
            command,
            env=env,
            cwd=cwd,
            timeout_sec=timeout_sec,
        )
