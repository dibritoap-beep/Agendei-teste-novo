let hasAttemptedInitialMicRequest = false;

const MIC_PROMPTED_WEB_KEY = 'agendei_mic_prompted_web';
const MIC_PROMPTED_STANDALONE_KEY = 'agendei_mic_prompted_standalone';
const MIC_GRANTED_WEB_KEY = 'agendei_mic_granted_web';
const MIC_GRANTED_STANDALONE_KEY = 'agendei_mic_granted_standalone';

const isStandaloneMode = (): boolean => {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches === true ||
    (window.navigator as any)?.standalone === true
  );
};

const getPromptedKey = (): string =>
  isStandaloneMode() ? MIC_PROMPTED_STANDALONE_KEY : MIC_PROMPTED_WEB_KEY;

const getGrantedKey = (): string =>
  isStandaloneMode() ? MIC_GRANTED_STANDALONE_KEY : MIC_GRANTED_WEB_KEY;

const safeStorageGet = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const safeStorageSet = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
};

export async function getMicrophonePermissionState(): Promise<'granted' | 'denied' | 'prompt' | 'unknown'> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return 'unknown';
  }
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    if (status?.state === 'granted' || status?.state === 'denied' || status?.state === 'prompt') {
      return status.state;
    }
  } catch {
    // Safari/iOS does not support 'microphone' in Permissions API
  }
  return 'unknown';
}

export function requestMicrophonePermission(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return Promise.resolve(false);
  }

  let streamPromise: Promise<MediaStream>;
  try {
    streamPromise = navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    return Promise.resolve(false);
  }

  return streamPromise
    .then((stream) => {
      try {
        stream.getTracks().forEach((track) => track.stop());
      } catch {
        // ignore track stop errors
      }
      safeStorageSet(getGrantedKey(), 'true');
      return true;
    })
    .catch(() => false);
}

export async function requestMicrophoneOnFirstOpen(): Promise<void> {
  if (typeof window === 'undefined' || hasAttemptedInitialMicRequest) return;
  hasAttemptedInitialMicRequest = true;

  if (safeStorageGet(getGrantedKey()) === 'true') {
    return;
  }

  const state = await getMicrophonePermissionState();
  if (state === 'granted') {
    safeStorageSet(getGrantedKey(), 'true');
    return;
  }
  if (state === 'denied') {
    return;
  }

  const promptedKey = getPromptedKey();
  if (safeStorageGet(promptedKey) === 'true') {
    return;
  }

  safeStorageSet(promptedKey, 'true');
  await requestMicrophonePermission();
}

export function requestMicrophoneOnInstall(): void {
  if (typeof window === 'undefined') return;
  if (safeStorageGet(getGrantedKey()) === 'true') return;

  // On browsers without Permissions.query for microphone (e.g., iOS Safari),
  // invoke getUserMedia synchronously within the user click callstack.
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    safeStorageSet(getPromptedKey(), 'true');
    void requestMicrophonePermission();
    return;
  }

  void getMicrophonePermissionState().then((state) => {
    if (state === 'granted') {
      safeStorageSet(getGrantedKey(), 'true');
      return;
    }
    if (state === 'denied') {
      return;
    }
    safeStorageSet(getPromptedKey(), 'true');
    void requestMicrophonePermission();
  });
}
