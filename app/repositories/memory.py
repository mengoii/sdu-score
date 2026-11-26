"""In-memory storage (Assignment 5): plain Python objects kept in dictionaries.

Each table hands out auto-increment ids like a database would. Records know their store,
so they can follow relationships (team.players, match.events, ...) the way the API needs them.
Everything lives in RAM: restarting the server brings back the demo data only.
"""

from datetime import datetime
from typing import Any


class Record:
    defaults: dict[str, Any] = {}

    def __init__(self, store: "MemoryStore", **fields: Any):
        self._store = store
        self.id: int = 0
        for key, value in {**self.defaults, **fields}.items():
            setattr(self, key, value)

    def __repr__(self) -> str:
        return f"<{type(self).__name__} id={self.id}>"


class Faculty(Record):
    pass


class Team(Record):
    defaults = {"faculty_id": None, "coach_name": None}

    @property
    def faculty(self):
        return self._store.faculties.get(self.faculty_id) if self.faculty_id else None

    @property
    def players(self):
        return sorted(self._store.players.where(team_id=self.id), key=lambda p: (p.jersey_number or 0, p.id))

    @property
    def enrollments(self):
        return self._store.enrollments.where(team_id=self.id)


class Player(Record):
    defaults = {"student_id": None, "jersey_number": None, "position": None}

    @property
    def full_name(self) -> str:
        return f"{self.first_name} {self.last_name}".strip()


class Tournament(Record):
    pass


class Enrollment(Record):
    def __init__(self, store, **fields):
        super().__init__(store, **{"enrolled_at": datetime.now(), **fields})


class Match(Record):
    defaults = {
        "home_score": 0,
        "away_score": 0,
        "stage": None,
        "group_name": None,
        "leg": None,
        "home_penalties": None,
        "away_penalties": None,
    }

    @property
    def home_team(self):
        return self._store.teams.get(self.home_team_id)

    @property
    def away_team(self):
        return self._store.teams.get(self.away_team_id)

    @property
    def home_team_name(self) -> str:
        return self.home_team.name

    @property
    def away_team_name(self) -> str:
        return self.away_team.name

    @property
    def events(self):
        return sorted(self._store.events.where(match_id=self.id), key=lambda e: (e.minute or 0, e.id))


class MatchEvent(Record):
    defaults = {"assist_player_id": None, "is_auto": False}

    @property
    def player_name(self) -> str:
        return self._store.players.get(self.player_id).full_name

    @property
    def assist_player_name(self) -> str | None:
        if self.assist_player_id is None:
            return None
        return self._store.players.get(self.assist_player_id).full_name


class MemoryTable:
    def __init__(self, store: "MemoryStore", record_cls: type[Record]):
        self.store = store
        self.record_cls = record_cls
        self.rows: dict[int, Record] = {}
        self.next_id = 1

    def add(self, **fields: Any) -> Record:
        obj = self.record_cls(self.store, **fields)
        obj.id = self.next_id
        self.next_id += 1
        self.rows[obj.id] = obj
        return obj

    def get(self, id: int) -> Record | None:
        return self.rows.get(id)

    def all(self) -> list[Record]:
        return list(self.rows.values())  # dicts keep insertion order, so this is ordered by id

    def where(self, **equals: Any) -> list[Record]:
        return [r for r in self.rows.values() if all(getattr(r, k) == v for k, v in equals.items())]

    def update(self, obj: Record, **fields: Any) -> Record:
        for key, value in fields.items():
            setattr(obj, key, value)
        return obj

    def delete(self, obj: Record) -> None:
        self.rows.pop(obj.id, None)


class MemoryStore:
    """All application data. One instance is shared by every request (see app/deps.py)."""

    def __init__(self):
        self.faculties = MemoryTable(self, Faculty)
        self.teams = MemoryTable(self, Team)
        self.players = MemoryTable(self, Player)
        self.tournaments = MemoryTable(self, Tournament)
        self.enrollments = MemoryTable(self, Enrollment)
        self.matches = MemoryTable(self, Match)
        self.events = MemoryTable(self, MatchEvent)

    def commit(self) -> None:
        """Nothing to do: changes are applied to the objects immediately."""

    def rollback(self) -> None:
        """Not supported in memory; services validate everything before changing data."""
