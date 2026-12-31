"""CLI for the zero-dependency Python MIP v0.1 SDK (`mip-py` / `python3 -m modelinputprotocol`)."""

from __future__ import annotations

import json
import sys

from .protocol import (
    MIP_SCHEMA_URI,
    MIP_SDK_VERSION,
    connect_mip_process,
    format_conformance_markdown,
    get_mip_registry_json,
    get_mip_schema_json,
    run_mip_coexistence_conformance,
    run_mip_conformance,
    start_mip_mcp_bridge,
)

HELP_TEXT = (
    f"Model Input Protocol (MIP v0.1) Python CLI — modelinputprotocol {MIP_SDK_VERSION}\n"
    f"Schema: {MIP_SCHEMA_URI}\n\n"
    "Usage:\n"
    "  mip-py conformance [--coexistence] [--markdown] [--framed] -- <cmd> [args...]\n"
    "  mip-py bridge [--framed] -- <cmd> [args...]\n"
    "  mip-py schema\n"
    "  mip-py registry\n"
    "  mip-py --version\n"
)

_KNOWN_CONFORMANCE_FLAGS = frozenset({"--coexistence", "--markdown", "--framed"})
_KNOWN_BRIDGE_FLAGS = frozenset({"--framed"})


def _parse_spawn_args(rest: list[str], known_flags: frozenset[str]) -> tuple[list[str], list[str]]:
    if "--" in rest:
        sep = rest.index("--")
        return rest[:sep], rest[sep + 1 :]
    flags: list[str] = []
    idx = 0
    while idx < len(rest) and rest[idx] in known_flags:
        flags.append(rest[idx])
        idx += 1
    return flags, rest[idx:]


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in ("-h", "--help", "help"):
        sys.stdout.write(HELP_TEXT)
        return 0

    sub = args[0]
    if sub in ("-V", "--version"):
        sys.stdout.write(f"modelinputprotocol {MIP_SDK_VERSION}\n")
        return 0

    if sub == "schema":
        sys.stdout.write(get_mip_schema_json())
        return 0

    if sub == "registry":
        sys.stdout.write(get_mip_registry_json())
        return 0

    if sub == "conformance":
        flags, target = _parse_spawn_args(args[1:], _KNOWN_CONFORMANCE_FLAGS)
        unknown = [f for f in flags if f not in _KNOWN_CONFORMANCE_FLAGS]
        if unknown:
            sys.stderr.write(f'Unknown conformance flag "{unknown[0]}".\n')
            return 2
        if not target:
            sys.stderr.write("Missing host command after `--`.\n")
            return 2
        framed = "--framed" in flags
        coexistence = "--coexistence" in flags
        markdown = "--markdown" in flags
        with connect_mip_process(target, framed=framed) as client:
            report = (
                run_mip_coexistence_conformance(client)
                if coexistence
                else run_mip_conformance(client)
            )
        if markdown:
            sys.stdout.write(format_conformance_markdown(report))
        else:
            sys.stdout.write(json.dumps(report, indent=2) + "\n")
        return 0 if report["conformant"] else 1

    if sub == "bridge":
        flags, target = _parse_spawn_args(args[1:], _KNOWN_BRIDGE_FLAGS)
        unknown = [f for f in flags if f not in _KNOWN_BRIDGE_FLAGS]
        if unknown:
            sys.stderr.write(f'Unknown bridge flag "{unknown[0]}".\n')
            return 2
        if not target:
            sys.stderr.write("Missing host command after `--`.\n")
            return 2
        framed = "--framed" in flags
        try:
            with connect_mip_process(target, framed=framed) as client:
                return start_mip_mcp_bridge(client)
        except (BrokenPipeError, KeyboardInterrupt):
            return 0

    sys.stderr.write(f'Unknown subcommand "{sub}". Run "mip-py --help" for usage.\n')
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
