"""Pocket TTS Wyoming server that speaks each sentence as soon as it has come: the voice at the desk (Cmd+E), run by
hermes/docker-compose.yml (profile `voice`).

araa47/wyoming_pocket_tts does not declare streaming input: the desk's engine streams Hermes' answer in
(synthesize-start, -chunk, -stop) and the audio out, so each sentence is said once it is complete.

ponytail: patches the server's handler and info; the image is pinned to the version read
(1.4.11). Check both names still exist before raising the pin.
"""

import re

import wyoming_pocket_tts.handler as h
from wyoming.tts import (
    Synthesize,
    SynthesizeChunk,
    SynthesizeStart,
    SynthesizeStop,
    SynthesizeStopped,
)

SENTENCE_END = re.compile(r"(?<=[.!?…:;])\s+")


class StreamingHandler(h.PocketTTSEventHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._voice = None
        self._text = None  # None outside a text stream

    async def _say(self, text, voice):
        if text.strip():
            await super().handle_event(
                Synthesize(text=text.strip(), voice=voice).event()
            )

    async def handle_event(self, event):
        if SynthesizeStart.is_type(event.type):
            self._voice, self._text = SynthesizeStart.from_event(event).voice, ""
            return True
        if self._text is not None:
            if SynthesizeChunk.is_type(event.type):
                *sentences, self._text = SENTENCE_END.split(
                    self._text + SynthesizeChunk.from_event(event).text
                )
                for sentence in sentences:
                    await self._say(sentence, self._voice)
                return True
            if Synthesize.is_type(event.type):  # the whole text again, for old servers
                return True
            if SynthesizeStop.is_type(event.type):
                await self._say(self._text, self._voice)
                self._text = None
                await self.write_event(SynthesizeStopped().event())
                return True
        if Synthesize.is_type(event.type):  # one-shot request: empty text still gets its (empty) audio
            synthesize = Synthesize.from_event(event)
            return await super().handle_event(Synthesize(text=synthesize.text or "", voice=synthesize.voice).event())
        return await super().handle_event(event)


_get_wyoming_info = h.get_wyoming_info


def get_wyoming_info(*args, **kwargs):
    info = _get_wyoming_info(*args, **kwargs)
    for program in info.tts:
        program.supports_synthesize_streaming = True
    return info


h.PocketTTSEventHandler = StreamingHandler
h.get_wyoming_info = get_wyoming_info

from wyoming_pocket_tts.__main__ import run  # noqa: E402  (imports the patched names)

run()
