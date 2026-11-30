# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The SFTP backend against a real SFTP server (paramiko's, on the loopback, over a directory):
the key sign-in, the host key check, and the files on the server."""

from __future__ import annotations

import os
import socket
import threading
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import paramiko
import pytest
from paramiko.common import (
    AUTH_FAILED,
    AUTH_SUCCESSFUL,
    OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED,
    OPEN_SUCCEEDED,
)
from paramiko.sftp import SFTP_NO_SUCH_FILE, SFTP_OK

from untraded_store import clips
from untraded_store.clips import ClipCache, ClipStoreError, SftpClipStore, SftpSettings

USER = "u100"


class Server(paramiko.ServerInterface):
    def __init__(self, allowed: paramiko.PKey) -> None:
        self.allowed = allowed

    def check_auth_publickey(self, username: str, key: paramiko.PKey) -> int:
        ok = username == USER and key.get_base64() == self.allowed.get_base64()
        return AUTH_SUCCESSFUL if ok else AUTH_FAILED

    def get_allowed_auths(self, username: str) -> str:
        return "publickey"

    def check_channel_request(self, kind: str, chanid: int) -> int:
        return OPEN_SUCCEEDED if kind == "session" else OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED


class Handle(paramiko.SFTPHandle):
    filename: str
    readfile: Any
    writefile: Any

    def stat(self) -> Any:
        return paramiko.SFTPAttributes.from_stat(os.fstat(self.readfile.fileno()))


class Files(paramiko.SFTPServerInterface):
    """The server's files: a directory, `ROOT` (set per test)."""

    ROOT = Path()

    def _path(self, path: str) -> Path:
        return self.ROOT / self.canonicalize(path).lstrip("/")

    def open(self, path: str, flags: int, attr: Any) -> Any:
        target = self._path(path)
        writing = flags & (os.O_WRONLY | os.O_RDWR)
        try:
            file = target.open("wb" if writing else "rb")
        except FileNotFoundError:
            return SFTP_NO_SUCH_FILE
        handle = Handle(flags)
        handle.filename = str(target)
        handle.readfile = file
        handle.writefile = file
        return handle

    def stat(self, path: str) -> Any:
        try:
            return paramiko.SFTPAttributes.from_stat(self._path(path).stat())
        except FileNotFoundError:
            return SFTP_NO_SUCH_FILE

    lstat = stat

    def remove(self, path: str) -> int:
        try:
            self._path(path).unlink()
        except FileNotFoundError:
            return SFTP_NO_SUCH_FILE
        return SFTP_OK

    def posix_rename(self, oldpath: str, newpath: str) -> int:
        self._path(oldpath).replace(self._path(newpath))
        return SFTP_OK

    def mkdir(self, path: str, attr: Any) -> int:
        self._path(path).mkdir()
        return SFTP_OK


@pytest.fixture
def box(tmp_path: Path) -> Iterator[tuple[SftpSettings, Path, paramiko.PKey]]:
    """A running SFTP server, and the settings that reach it: the user's key, the host key."""
    root = tmp_path / "server"
    root.mkdir()
    Files.ROOT = root
    host_key = paramiko.ECDSAKey.generate()
    user_key = paramiko.ECDSAKey.generate()
    user_key.write_private_key_file(str(tmp_path / "id"))
    listener = socket.create_server(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    (tmp_path / "known_hosts").write_text(
        f"[127.0.0.1]:{port} {host_key.get_name()} {host_key.get_base64()}\n"
    )
    transports: list[paramiko.Transport] = []

    def serve() -> None:
        while True:
            try:
                conn, _ = listener.accept()
            except OSError:
                return
            transport = paramiko.Transport(conn)
            transport.add_server_key(host_key)
            transport.set_subsystem_handler("sftp", paramiko.SFTPServer, Files)
            transport.start_server(server=Server(user_key))
            transports.append(transport)

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    settings = SftpSettings(
        host="127.0.0.1",
        user=USER,
        key_file=tmp_path / "id",
        known_hosts=tmp_path / "known_hosts",
        port=port,
        directory="untraded",
        timeout=10,
    )
    (root / "untraded").mkdir()
    yield settings, root, host_key
    listener.close()
    for transport in transports:
        transport.close()


def test_a_clip_goes_to_the_server_and_comes_back(
    box: tuple[SftpSettings, Path, paramiko.PKey], tmp_path: Path
) -> None:
    settings, root, _ = box
    store = SftpClipStore(settings, ClipCache(tmp_path / "cache"))
    team, clip = uuid.uuid4(), uuid.uuid4()
    key = clips.key(team, clip, "mp4")
    source = tmp_path / "in.mp4"
    source.write_bytes(b"\x00\x00\x00\x18ftypisom" + bytes(5000))
    store.put(key, source)
    on_server = root / "untraded" / "clips" / str(team) / f"{clip}.mp4"
    assert on_server.read_bytes() == source.read_bytes()
    assert not list(on_server.parent.glob("*.part"))

    store.cache.discard(key)  # as on another machine: fetched from the server
    assert store.local_file(key).read_bytes() == source.read_bytes()
    store.delete(key)
    assert not on_server.exists()
    with pytest.raises(clips.ClipMissingError):
        store.local_file(key)


def test_an_unknown_host_key_is_refused(
    box: tuple[SftpSettings, Path, paramiko.PKey], tmp_path: Path
) -> None:
    settings, _, _ = box
    other = paramiko.ECDSAKey.generate()
    (tmp_path / "wrong_hosts").write_text(
        f"[127.0.0.1]:{settings.port} {other.get_name()} {other.get_base64()}\n"
    )
    (tmp_path / "empty_hosts").write_text("")
    for known in ("wrong_hosts", "empty_hosts"):
        store = SftpClipStore(
            SftpSettings(**{**settings.__dict__, "known_hosts": tmp_path / known}),
            ClipCache(tmp_path / "cache"),
        )
        with pytest.raises(ClipStoreError, match="unreachable"):
            store.local_file(clips.key(uuid.uuid4(), uuid.uuid4(), "jpg"))


def test_another_key_cannot_sign_in(
    box: tuple[SftpSettings, Path, paramiko.PKey], tmp_path: Path
) -> None:
    settings, _, _ = box
    paramiko.ECDSAKey.generate().write_private_key_file(str(tmp_path / "other"))
    store = SftpClipStore(
        SftpSettings(**{**settings.__dict__, "key_file": tmp_path / "other"}),
        ClipCache(tmp_path / "cache"),
    )
    with pytest.raises(ClipStoreError, match="unreachable"):
        store.local_file(clips.key(uuid.uuid4(), uuid.uuid4(), "jpg"))
