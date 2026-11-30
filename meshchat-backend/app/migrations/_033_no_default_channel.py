import aiosqlite


async def migrate(conn: aiosqlite.Connection) -> None:
    """Nothing to do; the number stays taken.

    Upstream added a channel of its own here, so every new install joined it. MeshChat adds no channel.
    Installs that ran the old step keep that channel until their owner deletes it.
    """
