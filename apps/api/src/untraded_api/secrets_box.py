# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Secrets stored in the database, sealed with UNTRADED_SECRET_KEY. The format lives in
`untraded_store.secrets_box`, which the worker shares: it opens a team's Discord webhook."""

from __future__ import annotations

from untraded_store.secrets_box import NONCE_BYTES, VERSION, decrypt, encrypt, secret_key

__all__ = ["NONCE_BYTES", "VERSION", "decrypt", "encrypt", "secret_key"]
