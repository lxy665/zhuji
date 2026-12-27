"""Relational data for private member standings."""
from sqlalchemy import Column, Date, ForeignKey, Index, Integer, JSON, Numeric, String, Table, Uuid, text
from sqlalchemy.dialects.mysql import DATETIME
from app.core.database import Base

metadata = Base.metadata
challenges = Table("challenges", metadata,
    Column("id", Uuid(), primary_key=True),
    Column("created_at", DATETIME(fsp=6), server_default=text("(UTC_TIMESTAMP(6))"), nullable=False),
    Column("creator_id", Uuid(), ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
    Column("name", String(80), nullable=False),
    Column("start_date", Date(), nullable=False),
    Column("end_date", Date(), nullable=False),
    Column("visibility", String(12), nullable=False),
    Column("legacy_code", String(32, collation="utf8mb4_bin"), unique=True),
    Column("invite_code", String(32, collation="utf8mb4_bin"), nullable=False, unique=True),
    Column("target_metric", String(12), nullable=False),
    Column("target", Numeric(16, 3), nullable=False),
    Column("rule_version", Integer(), nullable=False),
    Index("ix_challenge_created", "created_at"),
    Index("ix_challenge_public_end", "visibility", "end_date"),
)
members = Table("challenge_members", metadata,
    Column("challenge_id", Uuid(), ForeignKey("challenges.id", ondelete="CASCADE"), primary_key=True),
    Column("user_id", Uuid(), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
    Column("alias", String(24), nullable=False),
    Column("periods", JSON(), nullable=False),
    Column("left_at", DATETIME(fsp=6)),
    Index("ix_challenge_members_user", "user_id", "left_at"),
)
events = Table("challenge_events", metadata,
    Column("challenge_id", Uuid(), ForeignKey("challenges.id", ondelete="CASCADE"), primary_key=True),
    Column("plan_event_id", Uuid(), ForeignKey("plan_events.id", ondelete="CASCADE"), primary_key=True),
    Column("user_id", Uuid(), ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
    Column("volume", Numeric(32, 3), nullable=False),
    Index("ix_challenge_events_member", "challenge_id", "user_id"),
)
scores = Table("challenge_scores", metadata,
    Column("challenge_id", Uuid(), ForeignKey("challenges.id", ondelete="CASCADE"), primary_key=True),
    Column("user_id", Uuid(), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
    Column("sessions", Integer(), nullable=False),
    Column("volume", Numeric(36, 3), nullable=False),
    Index("ix_challenge_scores_sessions", "challenge_id", "sessions"),
    Index("ix_challenge_scores_volume", "challenge_id", "volume"),
)
