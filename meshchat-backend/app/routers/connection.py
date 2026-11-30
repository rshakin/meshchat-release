"""Setting the radio up from the page: what is connected, finding, testing and changing."""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.services import connection

router = APIRouter(tags=["setup"])


class ChangeRequest(connection.Target):
    confirm_different: bool = False  # "I understand" for a radio other than the one used so far


class AcceptRequest(BaseModel):
    public_key: str


def _http(error: connection.SetupError) -> HTTPException:
    return HTTPException(status_code=error.status, detail=str(error))


@router.get("/radio/connection")
async def get_connection() -> dict:
    """The radio connection, whether it may be changed here, and the last change."""
    return connection.overview()


@router.get("/radio/devices")
async def get_devices() -> list[dict]:
    """USB serial devices the server can see. In Docker, only those passed into the container."""
    return connection.devices()


@router.post("/radio/connection/test", response_model=connection.TestResult)
async def test_connection(target: connection.Target) -> connection.TestResult:
    """Connect, read the radio's name and disconnect. Nothing on the radio or here changes."""
    try:
        return await connection.test(target)
    except connection.SetupError as e:
        raise _http(e) from None


@router.put("/radio/connection", status_code=202)
async def change_connection(body: ChangeRequest) -> dict:
    """Change to another connection. Saved only if the radio answers; otherwise the previous one
    is used again. Follow `change` in GET /radio/connection for the result."""
    target = connection.Target(**body.model_dump(exclude={"confirm_different"}))
    try:
        return await connection.change(target, confirm_different=body.confirm_different)
    except connection.SetupError as e:
        raise _http(e) from None


@router.post("/radio/connection/accept")
async def accept_radio(body: AcceptRequest) -> dict:
    """Use the different radio that answered. A backup is made first."""
    try:
        await connection.accept(body.public_key)
    except connection.SetupError as e:
        raise _http(e) from None
    return connection.overview()
