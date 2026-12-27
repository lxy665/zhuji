from sqlalchemy.dialects.mysql import insert
from sqlalchemy.exc import SQLAlchemyError

from app.core.security import utc_now
from app.models import ApiHour


def record_api_hour(engine, status: int, elapsed_ms: int) -> None:
    bucket = utc_now().replace(minute=0, second=0, microsecond=0)
    statement = insert(ApiHour).values(bucket=bucket, requests=1, errors=int(status >= 500), duration_ms=elapsed_ms)
    try:
        with engine.begin() as connection:
            connection.execute(statement.on_duplicate_key_update(
                requests=ApiHour.requests + 1,
                errors=ApiHour.errors + statement.inserted.errors,
                duration_ms=ApiHour.duration_ms + statement.inserted.duration_ms,
            ))
    except SQLAlchemyError:
        # A metrics write must never change the outcome of the original request.
        return
