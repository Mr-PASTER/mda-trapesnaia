from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_roles
from app.db.session import get_db
from app.integrations.ldap import LdapUnavailable
from app.models import User, UserRole
from app.schemas.hall_assignment import HallAssignmentApply, HallAssignmentRequest, HallAssignmentResult
from app.services import access, hall_assignment

router = APIRouter(prefix="/hall-assignment", tags=["operator:hall-assignment"])
_guard = require_roles(UserRole.operator)


@router.post("", response_model=HallAssignmentResult)
async def preview(
    payload: HallAssignmentRequest, db: AsyncSession = Depends(get_db),
    _: User = Depends(_guard),
) -> HallAssignmentResult:
    try:
        return await hall_assignment.plan_assignment(db, payload)
    except hall_assignment.AssignmentError as exc:
        raise HTTPException(400, detail=str(exc)) from exc
    except LdapUnavailable as exc:
        raise HTTPException(503, detail="ldap_unavailable") from exc


@router.put("", response_model=HallAssignmentResult)
async def apply(
    payload: HallAssignmentApply, db: AsyncSession = Depends(get_db), actor: User = Depends(_guard),
) -> HallAssignmentResult:
    try:
        result = await hall_assignment.apply_assignment(db, actor.id, payload, payload.expected)
    except access.AccessDenied as exc:
        raise HTTPException(403, detail="forbidden") from exc
    except hall_assignment.AssignmentError as exc:
        raise HTTPException(409 if str(exc) == "assignment_changed" else 400, detail=str(exc)) from exc
    except LdapUnavailable as exc:
        raise HTTPException(503, detail="ldap_unavailable") from exc
    await db.commit()
    return result
