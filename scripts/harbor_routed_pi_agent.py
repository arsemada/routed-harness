"""Harbor Pi agent that loads the routed-harness extension inside the task container.

Pi 1.10.0 reads ``$PI_CODING_AGENT_DIR/extensions`` and ``$HOME/.pi/agent/extensions``.
This subclass installs Node 22 + Pi with retry-hardened HTTP/1.1 downloads,
uploads ``plugin/`` and ``policy/`` to both extension directories, and passes
``GEMINI_API_KEY`` and ``NVIDIA_API_KEY`` to the ``pi`` process.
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
_NODE_VERSION = "v22.19.0"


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

    async def install(self, environment: BaseEnvironment) -> None:
        """Install Node 22 and Pi with direct HTTP/1.1 tarball download and retries.

        Avoids Harbor's default nvm git-clone step, which failed with HTTP/2 stream
        resets and 360s setup timeouts on Docker Desktop during SWE-rebench runs.
        Writes a lightweight ``~/.nvm/nvm.sh`` shim so ``Pi.run()`` can source it.
        """
        await self.ensure_system_dependencies(environment, ("curl",))
        install_version = self.version() or "1.10.0"
        version_spec = f"@{install_version}" if install_version else "@latest"
        package_name = self._package_name()
        pkg_ref = shlex.quote(f"{package_name}{version_spec}")
        target_ver = shlex.quote(str(install_version))

        script = f"""set -euo pipefail
mkdir -p "$HOME/.nvm" "$HOME/.local"
if [ -f "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh" || true; fi
export PATH="$HOME/.local/node/bin:$PATH"

has_node22() {{
  command -v node >/dev/null 2>&1 || return 1
  major=$(node -p "parseInt(process.versions.node.split('.')[0], 10)" 2>/dev/null || echo 0)
  [ "$major" -ge 22 ]
}}

has_target_pi() {{
  command -v pi >/dev/null 2>&1 || return 1
  ver=$(pi --version 2>/dev/null | tr -d '\\r\\n' || true)
  [ "$ver" = {target_ver} ]
}}

if ! has_node22; then
  arch=$(uname -m)
  case "$arch" in
    x86_64|amd64) node_arch="x64" ;;
    aarch64|arm64) node_arch="arm64" ;;
    *) node_arch="x64" ;;
  esac
  url="https://nodejs.org/dist/{_NODE_VERSION}/node-{_NODE_VERSION}-linux-${{node_arch}}.tar.gz"
  tmp_tgz="/tmp/node-{_NODE_VERSION}.tar.gz"
  downloaded=0
  for attempt in 1 2 3; do
    if curl --http1.1 --retry 4 --retry-all-errors --retry-delay 3 --connect-timeout 30 --max-time 180 -fsSL "$url" -o "$tmp_tgz"; then
      downloaded=1
      break
    fi
    sleep $((attempt * 3))
  done
  if [ "$downloaded" -eq 1 ]; then
    rm -rf "$HOME/.local/node"
    mkdir -p "$HOME/.local/node"
    tar -xzf "$tmp_tgz" --strip-components=1 -C "$HOME/.local/node"
    rm -f "$tmp_tgz"
    export PATH="$HOME/.local/node/bin:$PATH"
    printf 'export PATH="%s/bin:$PATH"\\n' "$HOME/.local/node" > "$HOME/.nvm/nvm.sh"
  else
    for attempt in 1 2 3; do
      if GIT_HTTP_VERSION=HTTP/1.1 curl --http1.1 --retry 3 --connect-timeout 30 -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.2/install.sh | env -u NODE_VERSION bash; then
        break
      fi
      sleep $((attempt * 3))
    done
    export NVM_DIR="$HOME/.nvm"
    . "$NVM_DIR/nvm.sh"
    nvm install 22
    nvm alias default 22
  fi
fi

if [ ! -f "$HOME/.nvm/nvm.sh" ]; then
  node_bin=$(dirname "$(command -v node)")
  printf 'export PATH="%s:$PATH"\\n' "$node_bin" > "$HOME/.nvm/nvm.sh"
fi

if ! has_target_pi; then
  npm config set fetch-retries 5 || true
  npm config set fetch-retry-mintimeout 5000 || true
  npm config set fetch-retry-maxtimeout 60000 || true
  installed=0
  for attempt in 1 2 3; do
    if npm install -g --no-audit --no-fund --ignore-scripts {pkg_ref}; then
      installed=1
      break
    fi
    sleep $((attempt * 4))
  done
  if [ "$installed" -ne 1 ]; then
    echo "Failed to install {package_name}{version_spec} after 3 attempts" >&2
    exit 1
  fi
fi

pi --version
"""
        await self.exec_as_agent(environment, command=script)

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
