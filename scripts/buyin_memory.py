"""Runtime memory guard for the server-side Buyin collector.

The collector drives Chromium through Playwright's bundled Node process.  On a
small server or a memory-limited container that process can be killed by the
kernel while Python is still running, which used to surface as a vague
``BUYIN_COLLECTOR_INCOMPLETE`` error.  Keep the measurements in one small
stdlib-only module so the CLI can explain the problem before starting a run.
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Dict, Optional

MIB = 1024 * 1024
DEFAULT_MIN_AVAILABLE_MB = 512


def _read_text(path: Path) -> Optional[str]:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return None


def _read_int(path: Path) -> Optional[int]:
    value = _read_text(path)
    if value is None or value == "max":
        return None
    try:
        return int(value)
    except ValueError:
        return None


def _read_meminfo(path: Path) -> Optional[int]:
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return None
    for line in lines:
        if line.startswith("MemAvailable:"):
            fields = line.split()
            if len(fields) >= 2:
                try:
                    return int(fields[1]) * 1024
                except ValueError:
                    return None
    return None


def _read_memory_stat(path: Path) -> Dict[str, int]:
    result: Dict[str, int] = {}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return result
    for line in lines:
        fields = line.split()
        if len(fields) != 2:
            continue
        try:
            result[fields[0]] = int(fields[1])
        except ValueError:
            continue
    return result


def _cgroup_available(root: Path) -> Optional[int]:
    """Return available bytes inside a cgroup, or None when unlimited/unknown.

    Both cgroup v2 and the common v1 unified hierarchy are checked.  Inactive
    file cache is treated as reclaimable; without that adjustment a normal
    container with warm page cache would look falsely out of memory.
    """
    v2 = root / "memory.max"
    if v2.exists():
        limit = _read_int(v2)
        if limit is None:
            return None
        current = _read_int(root / "memory.current") or 0
        stat = _read_memory_stat(root / "memory.stat")
        reclaimable = stat.get("inactive_file", 0)
        return max(0, limit - max(0, current - reclaimable))

    v1_limit = root / "memory" / "memory.limit_in_bytes"
    if v1_limit.exists():
        limit = _read_int(v1_limit)
        if limit is None or limit >= (1 << 60):
            return None
        current = _read_int(root / "memory" / "memory.usage_in_bytes") or 0
        stat = _read_memory_stat(root / "memory" / "memory.stat")
        reclaimable = stat.get("total_inactive_file", 0)
        return max(0, limit - max(0, current - reclaimable))
    return None


def memory_snapshot(
    meminfo: Optional[Path] = None,
    cgroup_root: Optional[Path] = None,
) -> Dict[str, Optional[int]]:
    meminfo_path = meminfo or Path("/proc/meminfo")
    cgroup_path = cgroup_root or Path("/sys/fs/cgroup")
    host_available = _read_meminfo(meminfo_path)
    cgroup_available = _cgroup_available(cgroup_path)
    if host_available is None and cgroup_available is None:
        available = None
    elif host_available is None:
        available = cgroup_available
    elif cgroup_available is None:
        available = host_available
    else:
        available = min(host_available, cgroup_available)
    return {
        "hostAvailableBytes": host_available,
        "cgroupAvailableBytes": cgroup_available,
        "availableBytes": available,
    }


def min_available_bytes(environment: Optional[Dict[str, str]] = None) -> int:
    env = os.environ if environment is None else environment
    raw = env.get("BUYIN_COLLECTOR_MIN_AVAILABLE_MB", "").strip()
    try:
        value = int(raw)
    except ValueError:
        value = DEFAULT_MIN_AVAILABLE_MB
    return max(128, min(value, 65536)) * MIB


def require_collector_memory(
    environment: Optional[Dict[str, str]] = None,
    meminfo: Optional[Path] = None,
    cgroup_root: Optional[Path] = None,
    snapshot: Optional[Dict[str, Optional[int]]] = None,
) -> Dict[str, Optional[int]]:
    snapshot = snapshot or memory_snapshot(meminfo=meminfo, cgroup_root=cgroup_root)
    available = snapshot["availableBytes"]
    required = min_available_bytes(environment)
    if available is not None and available < required:
        required_mb = required // MIB
        available_mb = available // MIB
        raise RuntimeError(
            "BUYIN_COLLECTOR_LOW_MEMORY: "
            f"可用内存约 {available_mb} MB，低于采集所需的最低 {required_mb} MB。"
            "请为服务器或 Docker 容器增加可用内存后重试。"
        )
    return snapshot


def describe_memory(snapshot: Dict[str, Optional[int]]) -> str:
    available = snapshot.get("availableBytes")
    if available is None:
        return "内存状态未知"
    return f"可用内存约 {available // MIB} MB"
