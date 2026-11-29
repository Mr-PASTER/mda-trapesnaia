import uuid
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints


class DirectoryCondition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    attribute: Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z][A-Za-z0-9-]{0,63}$")]
    value: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]


class HallAssignmentRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    hall_id: uuid.UUID
    conditions: list[DirectoryCondition] = Field(min_length=1, max_length=4)


class HallAssignmentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rules: list[HallAssignmentRule] = Field(min_length=1, max_length=20)
    include_assigned: bool = False


class HallAssignmentApply(HallAssignmentRequest):
    expected: dict[uuid.UUID, uuid.UUID] = Field(min_length=1, max_length=2000)


class HallAssignmentRow(BaseModel):
    user_id: uuid.UUID
    full_name: str
    hall_ids: list[uuid.UUID]


class HallAssignmentResult(BaseModel):
    assignments: list[HallAssignmentRow]
    conflicts: list[HallAssignmentRow]
    matched_by_rule: list[int]
