from datetime import datetime
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict

# SDU plays in Almaty. Kick-off times are stored as Almaty wall-clock time without a zone: that is what the
# admin form sends and what the imported Telegram reports contain.
LOCAL_TZ = ZoneInfo("Asia/Almaty")


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


def to_local_naive(value: datetime) -> datetime:
    """A time with a zone (e.g. ...Z or ...+05:00) becomes Almaty time; a time without a zone is kept as typed."""
    if value.tzinfo is not None:
        return value.astimezone(LOCAL_TZ).replace(tzinfo=None)
    return value
