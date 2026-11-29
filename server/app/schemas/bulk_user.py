import uuid

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models import MealKind, UserRole


class BulkUserSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: UserRole | None = None
    hall_ids: set[uuid.UUID] | None = Field(default=None, max_length=100)
    is_active: bool | None = None
    default_meal_type_id: uuid.UUID | None = None
    meals: dict[MealKind, bool] = Field(default_factory=dict)

    @model_validator(mode="after")
    def check_settings(self) -> "BulkUserSettings":
        selected = self.model_dump(exclude_none=True, exclude={"meals"})
        if not selected and not self.meals:
            raise ValueError("Выберите хотя бы один параметр")
        return self


class BulkUserRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_ids: list[uuid.UUID] = Field(min_length=1, max_length=2000)
    settings: BulkUserSettings


class BulkUserIssue(BaseModel):
    user_id: uuid.UUID | None = None
    code: str


class BulkUserResult(BaseModel):
    changed_ids: list[uuid.UUID] = Field(default_factory=list)
    issues: list[BulkUserIssue] = Field(default_factory=list)
    applied: bool = False
