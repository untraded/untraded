# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Secrets stored in the database (every column: `SEALED` in `untraded_worker.secret_key`), in
the format the collector reads (`apps/collector/src/secrets.ts`): version byte 1, 12-byte random
nonce, AES-256-GCM ciphertext and its 16-byte tag. The key is UNTRADED_SECRET_KEY (32 bytes,
base64); the id of the row's owner (the source, the team) is the additional authenticated data,
so a secret copied onto another row does not decrypt.

Shared by the API, which seals, and the worker, which opens a team's Discord webhook and moves
everything to another key (`untraded-worker change-secret-key`)."""

from __future__ import annotations

import base64
import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

VERSION = 1
NONCE_BYTES = 12


def secret_key(encoded: str | None, variable: str = "UNTRADED_SECRET_KEY") -> bytes:
    """The key in `encoded`. An error names the `variable` it came from, never its value."""
    if not encoded:
        raise ValueError(f"missing {variable} (32 bytes, base64)")
    # As lenient as the collector's Node decoder, which reads the same variable: the padding
    # may be missing (`openssl rand -base64 32 | tr -d =`), and URL-safe letters are accepted.
    text = encoded.strip().replace("-", "+").replace("_", "/")
    text += "=" * (-len(text) % 4)
    try:
        key = base64.b64decode(text, validate=True)
    except ValueError as error:  # binascii.Error, or a letter outside ASCII
        raise ValueError(f"{variable} is not base64") from error
    if len(key) != 32:
        raise ValueError(f"{variable} must be 32 bytes once decoded, got {len(key)}")
    return key


def encrypt(key: bytes, plaintext: str, aad: str) -> bytes:
    nonce = os.urandom(NONCE_BYTES)
    sealed = AESGCM(key).encrypt(nonce, plaintext.encode("utf-8"), aad.encode("utf-8"))
    return bytes([VERSION]) + nonce + sealed


def decrypt(key: bytes, sealed: bytes, aad: str) -> str:
    if len(sealed) < 1 + NONCE_BYTES + 16 or sealed[0] != VERSION:
        raise ValueError("unknown secret format")
    nonce, body = sealed[1 : 1 + NONCE_BYTES], sealed[1 + NONCE_BYTES :]
    return AESGCM(key).decrypt(nonce, body, aad.encode("utf-8")).decode("utf-8")


def try_decrypt(key: bytes, sealed: bytes, aad: str) -> str | None:
    """What `encrypt` sealed, or None when this key does not open it."""
    try:
        return decrypt(key, sealed, aad)
    except (InvalidTag, ValueError):  # another key, a damaged value: none says more
        return None
