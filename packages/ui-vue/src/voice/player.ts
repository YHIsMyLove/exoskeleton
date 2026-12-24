/** 语音播报播放器：支持立即停止并清空缓冲（打断/开口停播报）。 */

export interface VoicePlayer {
  play(input: { data: Uint8Array; mimeType: string }): Promise<void>;
  cancel(): void;
  isPlaying(): boolean;
}

export function createVoicePlayer(): VoicePlayer {
  let audio: HTMLAudioElement | null = null;
  let objectUrl = "";
  let pending: (() => void) | null = null;
  let playing = false;

  function cleanup(): void {
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.src = "";
      audio = null;
    }
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = "";
    }
  }

  function finish(): void {
    if (!playing && pending === null) return;
    playing = false;
    cleanup();
    const resolve = pending;
    pending = null;
    resolve?.();
  }

  return {
    play({ data, mimeType }) {
      finish();
      if (typeof Audio === "undefined" || typeof URL.createObjectURL !== "function") {
        return Promise.resolve();
      }
      const blob = new Blob([data as BlobPart], { type: mimeType });
      objectUrl = URL.createObjectURL(blob);
      const element = new Audio(objectUrl);
      audio = element;
      playing = true;
      return new Promise<void>((resolve) => {
        pending = resolve;
        let settled = false;
        const done = (): void => {
          if (settled) return;
          settled = true;
          finish();
        };
        element.onended = done;
        element.onerror = done;
        void element.play().catch(done);
      });
    },

    cancel() {
      finish();
    },

    isPlaying: () => playing,
  };
}
