"""
Records what smakbot's status API answers for /stations and /stations?name=,
from smakbot's real radio code (musicbot/radio.py) and SomaFM's live channel
list, as test/smakbot/stations.json: the fake smakbot in
test/harness.js answers from it, so Luna's tests use smakbot's own answers.

Regenerate (from the MusicBot folder, after building smakbot's image):
  docker run --rm -i -v "$PWD/config:/musicbot/config:ro" -v <Luna>/test/smakbot:/out \
    --entrypoint python smak/musicbot:latest - < <Luna>/test/smakbot/make-stations.py
(smakbot prints its start-up lines on stdout, so the JSON goes to /out.)
"""
import asyncio, json, pathlib
from musicbot.logs import install_logger
install_logger()
from musicbot import radio, somafm

KEEP = ["groovesalad", "gsclassic", "secretagent", "dronezone", "lush", "sonicuniverse", "jazz24"]
NAMES = ["groove salad", "Groove Salad", "grove salad", "Secret Agent", "SomaFM's Secret Agent station", "jazz 24",
         "Jazz24", "drone zone", "chill music", "spy jazz"]

async def main():
    r = radio.Radio([somafm.SomaFM(), radio.StaticStations(pathlib.Path("config/radio_stations.json"))])
    import aiohttp
    async with aiohttp.ClientSession() as s:
        found, _ = await r.stations(s)
    found = [st for st in found if st["id"] in KEEP]
    found.sort(key=lambda st: (-(st["listeners"] or 0), st["name"].lower()))
    by_name = {}
    for q in NAMES:
        st, closest = radio.find_station(found, q)
        by_name[q] = {"station": radio.public(st) if st else None, "closest": [radio.public(c) for c in closest], "unavailable": []}
    pathlib.Path("/out/stations.json").write_text(json.dumps(
        {"stations": [radio.public(st) for st in found], "unavailable": [], "byName": by_name}, indent=1) + "\n")

asyncio.run(main())
