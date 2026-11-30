# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Object stores shared by the API and the worker.

The clip store (`untraded_store.clips`): the videos and thumbnails of a team's stratbook, on the
local disk (self-hosting, the default) or on an SFTP server with a bounded local cache.
"""
