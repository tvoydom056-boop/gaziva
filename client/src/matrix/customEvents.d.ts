import type { RelationType } from 'matrix-js-sdk';

export interface GazivaSavedMessagesAccountData {
  room_id: string;
}

export interface GazivaTranscriptEventContent {
  'm.relates_to': {
    rel_type: RelationType.Reference;
    event_id: string;
  };
  text: string;
  language?: string;
}

declare module 'matrix-js-sdk/lib/@types/event' {
  interface TimelineEvents {
    'ru.gaziva.transcript': GazivaTranscriptEventContent;
  }

  interface AccountDataEvents {
    'ru.gaziva.saved_messages': GazivaSavedMessagesAccountData;
  }
}

declare module 'matrix-js-sdk/lib/@types/media' {
  interface AudioContent {
    'org.matrix.msc3245.voice'?: Record<string, never>;
    'org.matrix.msc1767.audio'?: {
      duration: number;
      waveform: number[];
    };
  }
}
