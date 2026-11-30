from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ValidationError

from app.services import personal

router = APIRouter(prefix="/personal", tags=["setup"])


class PersonalUpdate(BaseModel):
    repeater_key: str | None = None
    mention_terms: list[str] | None = None
    mention_ignore: list[str] | None = None
    mention_days: int | None = None
    dm_hide_days: int | None = None
    send_enabled: bool | None = None


@router.get("", response_model=personal.PersonalSettings)
async def get_personal() -> personal.PersonalSettings:
    """The personal settings; `saved` is false until something has been saved."""
    return await personal.get()


@router.patch("", response_model=personal.PersonalSettings)
async def update_personal(update: PersonalUpdate) -> personal.PersonalSettings:
    """Change the fields sent; the others stay as they are."""
    changes = update.model_dump(exclude_none=True)
    try:
        checked = personal.PersonalFields(**changes).model_dump(include=set(changes))
    except ValidationError as e:
        field = ".".join(str(p) for p in e.errors()[0]["loc"])
        raise HTTPException(status_code=422, detail=f"{field}: {e.errors()[0]['msg']}") from None
    return await personal.update(checked)


@router.post("/import", response_model=personal.PersonalSettings)
async def import_page_file(values: personal.PageFileValues) -> personal.PersonalSettings:
    """Copy the page file's values in. Does nothing once settings are saved."""
    return await personal.import_page_file(values)
