# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""What the API and the worker share.

The clip store (`untraded_store.clips`): the videos and thumbnails of a team's stratbook, on the
local disk (self-hosting, the default) or on an SFTP server with a bounded local cache.

The secrets kept in the database (`untraded_store.secrets_box`), and a team's Discord webhook
(`untraded_store.discord`): the API seals its address and tests it, the worker publishes with it.
"""
