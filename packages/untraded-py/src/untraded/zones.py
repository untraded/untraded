# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: MIT
"""Zones of a map: the game's place names grouped into lanes and bomb sites.

The game names every spot of a map (`player_tick.place`: `BombsiteA`, `LongA`, `Middle`...).
For each map with a table, a place belongs to one lane, `A`, `M` (mid) or `B`, or to a spawn
(`spawn`, also every place the table does not name); some places of a lane also belong to its
site, the zone the Ts must hold to take it. The tables were written by hand from the place names
seen in parsed matches, and checked against where the bomb is planted (team takes, measured on 114
matches, metrics-v1 § 6b). A map without a table has no zones: what reads zones says nothing
about it.

`VERSION` changes with any table: a metric that reads zones changes version with it.
"""

from __future__ import annotations

import hashlib
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

Lane = Literal["A", "M", "B", "spawn"]
Site = Literal["A", "B"]

VERSION = "1.0.0"
"""Version of the tables below."""

CT_SPAWN = "CTSpawn"
"""The CTs' spawn: a T smoke there cuts the rotation to either site."""

_SPAWN = ("TSpawn", "CTSpawn", "CTSideUpper", "BusStop", "")

# Place names by lane, then the places of each lane that make its site.
_LANES: dict[str, dict[str, str]] = {
    "de_ancient": {
        "A": "BombsiteA MainHall SideHall Outside",
        "M": "Middle TopofMid House TSideUpper Tunnel Water",
        "B": "BombsiteB Alley Ramp Ruins TSideLower SideEntrance",
    },
    "de_anubis": {
        "A": "BombsiteA Main Fountain Walkway Heaven Tunnel TunnelStairs TSideUpper Street TStairs",
        "M": "Middle MidDoors Canal Bridge PalaceInterior Water",
        "B": "BombsiteB OutsideLong Ruins Connector BackofB Alley Bricks LowerTunnel SnipersNest",
    },
    "de_cache": {
        "A": "BombsiteA Quad Squeaky Corner AHalls ABoost ForkLift Truck AMain LongA Lockers "
        "OutsideA AStairs Catwalk Toxic ElectricalBox Ladder Highway",
        "M": "Mid Middle Garage Boost Cubby Vents Sandbags Connector MidRoof CTLane TYard TTruck",
        "B": "BombsiteB Checkers Heaven Rafters Headshot TreeRoom BHalls BMain SunRoom OutsideB "
        "Useless Bear BackHall Red",
    },
    "de_dust2": {
        "A": "BombsiteA ARamp ExtendedA UnderA LongA ShortStairs Catwalk LongDoors OutsideLong "
        "Pit Side",
        "M": "MidDoors Middle TopofMid LowerTunnel",
        "B": "BombsiteB BDoors Hole UpperTunnel TunnelStairs OutsideTunnel TRamp",
    },
    "de_inferno": {
        "A": "BombsiteA Pit Graveyard Balcony Quad Apartments BackAlley Library Upstairs Kitchen "
        "Deck",
        "M": "Middle TopofMid LowerMid SecondMid Underpass Arch Bridge",
        "B": "BombsiteB Ruins Banana TRamp",
    },
    "de_mirage": {
        "A": "BombsiteA Stairs Jungle Scaffolding PalaceInterior PalaceAlley TRamp",
        "M": "Middle TopofMid Catwalk Underpass SnipersNest Connector Ladder",
        "B": "BombsiteB Truck Shop Apartments BackAlley House SideAlley",
    },
    "de_nuke": {
        "A": "BombsiteA Hut HutRoof Heaven Rafters Crane Squeaky Lobby Roof Hell Catwalk "
        "LockerRoom Observation",
        "M": "Outside Mini Secret Garage Silo",
        "B": "BombsiteB Ramp Vents Decon Tunnels Trophy Vending Control Admin",
    },
}
_SITES: dict[str, dict[str, str]] = {
    "de_ancient": {"A": "BombsiteA", "B": "BombsiteB Alley"},
    "de_anubis": {"A": "BombsiteA Fountain Heaven", "B": "BombsiteB BackofB Bricks"},
    "de_cache": {"A": "BombsiteA Quad ForkLift Corner ABoost Truck", "B": "BombsiteB Headshot"},
    "de_dust2": {"A": "BombsiteA ARamp ExtendedA UnderA", "B": "BombsiteB BDoors Hole"},
    "de_inferno": {"A": "BombsiteA Pit Graveyard Balcony", "B": "BombsiteB Ruins"},
    "de_mirage": {"A": "BombsiteA Stairs Jungle Scaffolding", "B": "BombsiteB Truck"},
    "de_nuke": {"A": "BombsiteA Hut HutRoof Heaven Crane", "B": "BombsiteB Vents Decon"},
}


@dataclass(frozen=True)
class MapZones:
    """One map's table: `lanes` (place → lane) and `sites` (place → site)."""

    lanes: Mapping[str, Lane]
    sites: Mapping[str, Site]

    def lane(self, place: str | None) -> Lane:
        """The lane of a place; a place the table does not name is a spawn."""
        return self.lanes.get(place or "", "spawn")

    def site(self, place: str | None) -> Site | None:
        """The site a place belongs to, if any."""
        return self.sites.get(place or "")


def _build(name: str) -> MapZones:
    lanes: dict[str, Lane] = dict.fromkeys(_SPAWN, "spawn")
    for lane, places in _LANES[name].items():
        for place in places.split():
            lanes[place] = lane  # type: ignore[assignment]
    sites: dict[str, Site] = {
        place: site  # type: ignore[misc]
        for site, places in _SITES[name].items()
        for place in places.split()
    }
    return MapZones(lanes=lanes, sites=sites)


ZONES: dict[str, MapZones] = {name: _build(name) for name in _LANES}
"""The maps with a table, by the map's name (`match.map`)."""


def zones(map_name: str | None) -> MapZones | None:
    """The table of a map, or None for a map without one."""
    return ZONES.get(map_name or "")


def digest() -> str:
    """A fingerprint of every table: a test pins it with `VERSION`, so that a table cannot
    change without its version (and the metrics that read it)."""
    text = repr(
        sorted((m, sorted(z.lanes.items()), sorted(z.sites.items())) for m, z in ZONES.items())
    )
    return hashlib.sha256(text.encode()).hexdigest()[:16]
