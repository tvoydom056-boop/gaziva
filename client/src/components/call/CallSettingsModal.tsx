import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  getMicrophoneStream,
  listAudioDevices,
  playTone,
  startLevelMeter,
  supportsOutputSelection,
  type AudioDeviceLists,
  type AudioDeviceOption,
  type LevelMeterHandle,
  type ToneHandle,
} from '../../lib/audioDevices';
import { updateCallPrefs } from '../../lib/callPrefs';
import { levelToActiveSegments } from '../../lib/callUtils';
import { useCallPrefs } from '../../hooks/useCallPrefs';
import { ChevronDownIcon, CloseIcon } from './CallIcons';

const SEGMENTS = 8;

export interface CallSettingsPreview {
  devices: AudioDeviceLists;
  micLevel?: number;
  speakerLevel?: number;
  micTesting?: boolean;
  sinkSupported?: boolean;
}

interface CallSettingsModalProps {
  open: boolean;
  onClose: () => void;
  /** Во время звонка индикатор микрофона работает постоянно */
  inCall?: boolean;
  /**
   * Микрофонный поток идущего звонка. Индикатор анализирует именно его —
   * второй getUserMedia на iOS Safari может заглушить трек звонка.
   */
  liveStream?: MediaStream | null;
  returnFocusRef?: RefObject<HTMLElement | null>;
  preview?: CallSettingsPreview;
}

function LevelMeter({ level, label }: { level: number; label: string }) {
  const active = levelToActiveSegments(level, SEGMENTS);
  return (
    <div
      role="meter"
      aria-valuemin={0}
      aria-valuemax={SEGMENTS}
      aria-valuenow={active}
      aria-label={label}
      className="flex items-center gap-1"
      data-testid={label === 'Уровень микрофона' ? 'mic-level' : 'speaker-level'}
    >
      {Array.from({ length: SEGMENTS }, (_, i) => (
        <span
          key={i}
          className={`w-1.5 h-3.5 rounded-[2px] ${i < active ? 'bg-online' : 'bg-border-default'}`}
        />
      ))}
    </div>
  );
}

function DeviceSelect({
  label,
  value,
  options,
  disabled = false,
  onChange,
  className = '',
}: {
  label: string;
  value: string;
  options: AudioDeviceOption[];
  disabled?: boolean;
  onChange: (deviceId: string) => void;
  className?: string;
}) {
  const known = value === '' || options.some((o) => o.deviceId === value);
  return (
    <div className={`relative min-w-0 ${className}`}>
      <select
        aria-label={label}
        value={known ? value : ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="w-full h-11 pl-3.5 pr-10 rounded-xl bg-surface border border-border-default text-[14px] text-text-primary truncate appearance-none focus:border-border-focus disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
      >
        <option value="">По умолчанию</option>
        {options.map((o) => (
          <option key={o.deviceId} value={o.deviceId}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-secondary" />
    </div>
  );
}

function Switch({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onToggle}
      className="w-full min-h-11 flex items-center justify-between gap-3 text-left cursor-pointer"
    >
      <span className="text-[14px] leading-[20px] text-text-primary">{label}</span>
      <span
        aria-hidden="true"
        className={`shrink-0 relative w-12 h-7 rounded-full transition-colors flex items-center ${
          checked ? 'bg-accent-solid' : 'bg-surface border border-border-default'
        }`}
      >
        <span
          className={`block w-5 h-5 rounded-full bg-text-primary transition-transform duration-150 ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </span>
    </button>
  );
}

function TestButton({
  active,
  kind,
  onClick,
}: {
  active: boolean;
  kind: 'mic' | 'speaker';
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={kind === 'mic' ? 'Проверить микрофон' : 'Проверить динамик'}
      className={`h-11 px-4 min-w-[120px] w-full md:w-auto rounded-xl border text-[14px] font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
        active
          ? 'bg-accent-soft border-accent-solid text-accent-text'
          : 'bg-surface border-border-default text-text-primary hover:bg-canvas'
      }`}
    >
      {active ? (
        <span aria-hidden="true" className="w-3 h-3 rounded-[2px] bg-current" />
      ) : kind === 'mic' ? (
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
          <circle cx="12" cy="12" r="4" fill="currentColor" />
        </svg>
      ) : (
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" />
        </svg>
      )}
      <span>{active ? 'Стоп' : 'Проверить'}</span>
    </button>
  );
}

const EMPTY_DEVICES: AudioDeviceLists = { inputs: [], outputs: [], labelsAvailable: false };

export function CallSettingsModal({
  open,
  onClose,
  inCall = false,
  liveStream = null,
  returnFocusRef,
  preview,
}: CallSettingsModalProps) {
  const prefs = useCallPrefs();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const [devices, setDevices] = useState<AudioDeviceLists>(preview?.devices ?? EMPTY_DEVICES);
  const [micTesting, setMicTesting] = useState(preview?.micTesting ?? false);
  const [micLevel, setMicLevel] = useState(preview?.micLevel ?? 0);
  const [speakerTesting, setSpeakerTesting] = useState(false);
  const [speakerLevel, setSpeakerLevel] = useState(preview?.speakerLevel ?? 0);
  const [micError, setMicError] = useState<string | null>(null);
  const sinkSupported = preview?.sinkSupported ?? supportsOutputSelection();

  const toneRef = useRef<ToneHandle | null>(null);
  const toneTimerRef = useRef<number | null>(null);

  const refreshDevices = useCallback(async () => {
    if (preview) return;
    try {
      setDevices(await listAudioDevices());
    } catch {
      setDevices(EMPTY_DEVICES);
    }
  }, [preview]);

  // Список устройств + реакция на подключение/отключение гарнитуры
  useEffect(() => {
    if (!open || preview) return;
    void refreshDevices();
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => void refreshDevices();
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, [open, preview, refreshDevices]);

  // Во время звонка — уровень отправляемого потока (нулевой, если микрофон выключен)
  useEffect(() => {
    if (!open || preview || !inCall || !liveStream) return;
    const meter = startLevelMeter(liveStream, setMicLevel);
    return () => meter.stop();
  }, [open, preview, inCall, liveStream]);

  // Вне звонка — отдельный захват микрофона по кнопке «Проверить»
  const micMeterActive = open && !preview && micTesting && !inCall;
  useEffect(() => {
    if (!micMeterActive) return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let meter: LevelMeterHandle | null = null;
    setMicError(null);
    void getMicrophoneStream(prefs.micDeviceId, prefs.noiseSuppression)
      .then((s) => {
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        meter = startLevelMeter(s, setMicLevel);
        void refreshDevices(); // после разрешения появляются названия устройств
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setMicError(err instanceof Error ? err.message : 'Не удалось включить микрофон');
        setMicTesting(false);
      });
    return () => {
      cancelled = true;
      meter?.stop();
      stream?.getTracks().forEach((t) => t.stop());
      setMicLevel(0);
    };
  }, [micMeterActive, prefs.micDeviceId, prefs.noiseSuppression, refreshDevices]);

  const stopSpeakerTest = useCallback(() => {
    toneRef.current?.stop();
    toneRef.current = null;
    if (toneTimerRef.current !== null) {
      window.clearTimeout(toneTimerRef.current);
      toneTimerRef.current = null;
    }
    setSpeakerTesting(false);
  }, []);

  const toggleSpeakerTest = useCallback(() => {
    if (speakerTesting) {
      stopSpeakerTest();
      return;
    }
    if (preview) {
      setSpeakerTesting(true);
      return;
    }
    toneRef.current = playTone('test', prefs.speakerDeviceId, setSpeakerLevel);
    setSpeakerTesting(true);
    toneTimerRef.current = window.setTimeout(stopSpeakerTest, 2700);
  }, [preview, prefs.speakerDeviceId, speakerTesting, stopSpeakerTest]);

  // Закрытие окна останавливает все проверки
  useEffect(() => {
    if (open) return;
    stopSpeakerTest();
    setMicTesting(false);
  }, [open, stopSpeakerTest]);

  useEffect(() => () => stopSpeakerTest(), [stopSpeakerTest]);

  // Esc, фокус-ловушка и возврат фокуса
  useEffect(() => {
    if (!open) return;
    const returnTarget = returnFocusRef?.current ?? null;
    const dialog = dialogRef.current;
    const focusables = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
    focusables()[0]?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      returnTarget?.focus();
    };
  }, [open, onClose, returnFocusRef]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-sm flex items-end md:items-center justify-center md:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="call-settings-modal"
        className="w-full md:max-w-[520px] bg-surface border border-border-default shadow-[0_16px_48px_rgba(0,0,0,0.65)] overflow-y-auto rounded-t-3xl rounded-b-none md:rounded-2xl px-4 pt-2 sheet-pb md:p-5 max-h-[90dvh] md:max-h-[88dvh] animate-sheet-up md:animate-pop-in"
      >
        <div aria-hidden="true" className="md:hidden w-9 h-1 rounded-full bg-border-strong mx-auto mb-3" />

        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-[17px] leading-[22px] font-semibold text-text-primary">
            Настройки звука
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="w-11 h-11 -mr-2 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="mt-4 space-y-2">
          {/* Микрофон */}
          <section className="rounded-2xl bg-surface-elevated p-4">
            <div className="flex items-center justify-between min-h-6 mb-3">
              <h3 className="text-[15px] leading-[20px] font-semibold text-text-primary">Микрофон</h3>
              <LevelMeter level={micLevel} label="Уровень микрофона" />
            </div>
            <div className="flex flex-col md:flex-row gap-2">
              <DeviceSelect
                className="flex-1"
                label="Микрофон"
                value={prefs.micDeviceId}
                options={devices.inputs}
                onChange={(id) => updateCallPrefs({ micDeviceId: id })}
              />
              {!inCall && (
                <TestButton
                  kind="mic"
                  active={micTesting}
                  onClick={() => setMicTesting((v) => !v)}
                />
              )}
            </div>
            {micError && (
              <p role="alert" className="mt-2 text-[12px] leading-[16px] text-danger-text">
                {micError}
              </p>
            )}
            {!micError && !devices.labelsAvailable && !preview && !inCall && (
              <p className="mt-2 text-[12px] leading-[16px] text-text-muted">
                Нажмите «Проверить», чтобы разрешить микрофон и увидеть названия устройств
              </p>
            )}
            <div className="mt-2">
              <Switch
                label="Входить с выключенным микрофоном"
                checked={prefs.joinMuted}
                onToggle={() => updateCallPrefs({ joinMuted: !prefs.joinMuted })}
              />
              <Switch
                label="Шумоподавление"
                checked={prefs.noiseSuppression}
                onToggle={() => updateCallPrefs({ noiseSuppression: !prefs.noiseSuppression })}
              />
            </div>
          </section>

          {/* Динамик */}
          <section className="rounded-2xl bg-surface-elevated p-4">
            <div className="flex items-center justify-between min-h-6 mb-3">
              <h3 className="text-[15px] leading-[20px] font-semibold text-text-primary">Динамик</h3>
              <LevelMeter level={speakerLevel} label="Уровень динамика" />
            </div>
            <div className="flex flex-col md:flex-row gap-2">
              <DeviceSelect
                className="flex-1"
                label="Динамик"
                value={prefs.speakerDeviceId}
                options={devices.outputs}
                disabled={!sinkSupported}
                onChange={(id) => updateCallPrefs({ speakerDeviceId: id })}
              />
              <TestButton kind="speaker" active={speakerTesting} onClick={toggleSpeakerTest} />
            </div>
            {!sinkSupported && (
              <p className="mt-2 text-[12px] leading-[16px] text-text-muted">
                Выбор динамика недоступен в этом браузере
              </p>
            )}
          </section>

          {/* Входящий звонок */}
          <section className="rounded-2xl bg-surface-elevated p-4">
            <h3 className="text-[15px] leading-[20px] font-semibold text-text-primary mb-3">
              Звук входящего звонка
            </h3>
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 md:gap-3">
              <span className="text-[14px] leading-[20px] text-text-secondary">Источник звука</span>
              <DeviceSelect
                className="w-full md:w-[60%] md:max-w-[280px]"
                label="Источник звука входящего звонка"
                value={prefs.ringtoneDeviceId}
                options={devices.outputs}
                disabled={!sinkSupported}
                onChange={(id) => updateCallPrefs({ ringtoneDeviceId: id })}
              />
            </div>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}
