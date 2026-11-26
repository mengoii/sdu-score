"""Storage interface used by the service layer.

Services only talk to a ``Store`` made of ``Table`` objects. Assignment 5 implements it
in memory (memory.py); a database implementation can be swapped in later without touching
services, schemas or routers.
"""

from typing import Any, Protocol, TypeVar

T = TypeVar("T")


class Table(Protocol[T]):
    def add(self, **fields: Any) -> T: ...
    def get(self, id: int) -> T | None: ...
    def all(self) -> list[T]: ...
    def where(self, **equals: Any) -> list[T]: ...
    def update(self, obj: T, **fields: Any) -> T: ...
    def delete(self, obj: T) -> None: ...


class Store(Protocol):
    faculties: Table
    teams: Table
    players: Table
    tournaments: Table
    enrollments: Table
    matches: Table
    events: Table

    def commit(self) -> None: ...
    def rollback(self) -> None: ...
