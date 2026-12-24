import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useNotificationPrefs } from '../hooks/useNotificationPrefs';
import {
  listAudioDevices,
  supportsOutputSelection,
  type AudioDeviceOption,
} from '../lib/audioDevices';
import {
  customSoundIdToPreset,
  deleteCustomSound,
  listCustomSounds,
  renameCustomSound,
  saveCustomSound,
  subscribeCustomSounds,
  type CustomSoundMeta,
} from '../lib/customSounds';
import {
  computeUntilMorningTs,
  isDndNow,
  updateNotificationPrefs,
} from '../lib/notificationPrefs';
import {
  MESSAGE_SOUND_PRESETS,
  playSoundOnce,
  RINGTONE_PRESETS,
  startRingtoneLoop,
  type SoundHandle,
} from '../lib/soundEngine';
import {
  isVibrationSupported,
  vibrateOnce,
  VIBRATION_PATTERNS,
  type VibrationPatternId,
} from '../lib/vibration';
import type { PushStatus } from '../matrix/push';
import { CloseIcon } from './icons';

interface NotificationSettingsPanelProps {
  push: PushStatus;
  pushBusy: boolean;
  pushFeedback: string | null;
  pushError: string | null;
  onTogglePush: () => void;
  onTestPush: () => void;
  onServerCallTest?: () => void;
  serverCallTestPhase?: 'idle' | 'countdown' | 'ringing';
  serverCallTestSecLeft?: number;
  onOpenCallDevices?: () => void;
  onCallsInMutedChanged?: (allowCalls: boolean) => void;
}

function ToggleRow({
  label,
  description,
  checked,
  disabled = false,
  onToggle,
}: {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-[14px] leading-[20px] font-medium text-text-primary">
          {label}
        </p>
        {description && (
          <p className="text-[12px] leading-[16px] text-text-secondary">
            {description}
          </p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={onToggle}
        className={`shrink-0 relative w-12 h-7 rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
          checked
            ? 'bg-accent-solid'
            : 'bg-surface-elevated border border-border-default'
        }`}
      >
        <span
          className={`block w-5 h-5 rounded-full bg-text-primary transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </button>
    </div>
  );
}

function SoundPickerRow({
  label,
  value,
  presets,
  customSounds,
  playingKey,
  previewKey,
  onChange,
  onPreview,
}: {
  label: string;
  value: string;
  presets: ReadonlyArray<{ id: string; label: string }>;
  customSounds: readonly CustomSoundMeta[];
  playingKey: string | null;
  previewKey: string;
  onChange: (soundId: string) => void;
  onPreview: (soundId: string, key: string) => void;
}) {
  const isPlaying = playingKey === previewKey;
  return (
    <div className="flex items-center gap-2">
      <label className="min-w-0 flex-1 flex flex-col gap-1">
        <span className="text-[12px] text-text-secondary">{label}</span>
        <select
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full h-10 px-3 rounded-xl bg-canvas border border-border-default text-[13.5px] text-text-primary focus:border-border-focus cursor-pointer"
        >
          <optgroup label="Встроенные">
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </optgroup>
          {customSounds.length > 0 && (
            <optgroup label="Мои звуки">
              {customSounds.map((s) => (
                <option key={s.id} value={customSoundIdToPreset(s.id)}>
                  ♪ {s.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      <button
        type="button"
        onClick={() => onPreview(value, previewKey)}
        disabled={value === 'none'}
        aria-label={isPlaying ? `Остановить ${label}` : `Прослушать ${label}`}
        title={isPlaying ? 'Стоп' : 'Прослушать'}
        className={`shrink-0 self-end w-10 h-10 rounded-xl border flex items-center justify-center text-[13px] transition-colors cursor-pointer disabled:opacity-40 ${
          isPlaying
            ? 'bg-accent-soft border-accent-solid text-accent-text'
            : 'bg-surface-elevated border-border-default text-text-primary hover:bg-canvas'
        }`}
      >
        {isPlaying ? '■' : '▶'}
      </button>
    </div>
  );
}

export function NotificationSettingsPanel({
  push,
  pushBusy,
  pushFeedback,
  pushError,
  onTogglePush,
  onTestPush,
  onServerCallTest,
  serverCallTestPhase = 'idle',
  serverCallTestSecLeft,
  onOpenCallDevices,
  onCallsInMutedChanged,
}: NotificationSettingsPanelProps) {
  const prefs = useNotificationPrefs();
  const [customSounds, setCustomSounds] = useState<CustomSoundMeta[]>([]);
  const [outputs, setOutputs] = useState<AudioDeviceOption[]>([]);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadFeedback, setUploadFeedback] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const previewHandleRef = useRef<SoundHandle | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const sinkSupported = supportsOutputSelection();
  const vibSupported = isVibrationSupported();
  const dndActiveNow = isDndNow(prefs);

  const stopPreview = () => {
    previewHandleRef.current?.stop();
    previewHandleRef.current = null;
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setPlayingKey(null);
  };

  useEffect(() => {
    const refresh = () => {
      void listCustomSounds().then(setCustomSounds);
    };
    refresh();
    const unsub = subscribeCustomSounds(refresh);
    if (sinkSupported) {
      void listAudioDevices()
        .then((d) => setOutputs(d.outputs))
        .catch(() => {});
    }
    return () => {
      unsub();
      stopPreview();
    };
  }, [sinkSupported]);

  const handlePreviewMessageSound = (soundId: string, key: string) => {
    if (playingKey === key) {
      stopPreview();
      return;
    }
    stopPreview();
    if (!soundId || soundId === 'none') return;
    previewHandleRef.current = playSoundOnce(soundId, {
      volume: prefs.volume,
      deviceId: prefs.outputDeviceId,
    });
    setPlayingKey(key);
    previewTimerRef.current = window.setTimeout(stopPreview, 3500);
  };

  const handlePreviewRingtone = (ringtoneId: string, key: string) => {
    if (playingKey === key) {
      stopPreview();
      return;
    }
    stopPreview();
    if (!ringtoneId || ringtoneId === 'none') return;
    previewHandleRef.current = startRingtoneLoop(ringtoneId, {
      volume: prefs.calls.ringVolume,
      deviceId: prefs.calls.ringtoneDeviceId,
      crescendoSec: prefs.calls.ringCrescendo ? 4 : 0,
    });
    setPlayingKey(key);
    previewTimerRef.current = window.setTimeout(stopPreview, 5000);
  };

  const handleUploadCustomSound = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    setUploadFeedback(null);
    try {
      const saved = await saveCustomSound(file, 'any');
      setUploadFeedback(`Добавлен звук «${saved.name}» (${saved.durationSec} с)`);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Не удалось загрузить звук',
      );
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteSound = async (id: string) => {
    const preset = customSoundIdToPreset(id);
    await deleteCustomSound(id);
    // Reset any references to deleted custom sound back to defaults
    updateNotificationPrefs((prev) => ({
      ...prev,
      direct:
        prev.direct.soundId === preset
          ? { ...prev.direct, soundId: 'note' }
          : prev.direct,
      group:
        prev.group.soundId === preset
          ? { ...prev.group, soundId: 'note' }
          : prev.group,
      calls:
        prev.calls.ringtoneId === preset
          ? { ...prev.calls, ringtoneId: 'classic' }
          : prev.calls,
    }));
  };

  return (
    <div className="space-y-4" data-testid="notification-settings-panel">
      {/* Личные чаты и Группы */}
      <section className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-4">
        <div>
          <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
            Уведомления и звуки
          </h2>
          <p className="text-[12px] leading-[16px] text-text-secondary">
            Настройки звуков и расписание хранятся только на этом устройстве
          </p>
        </div>

        {/* Личные чаты */}
        <div className="pt-2 border-t border-border-subtle space-y-2.5">
          <p className="text-[12px] font-semibold uppercase tracking-wider text-accent-text">
            Личные чаты
          </p>
          <ToggleRow
            label="Уведомления из личных чатов"
            checked={prefs.direct.enabled}
            onToggle={() =>
              updateNotificationPrefs((p) => ({
                ...p,
                direct: { ...p.direct, enabled: !p.direct.enabled },
              }))
            }
          />
          {prefs.direct.enabled && (
            <>
              <SoundPickerRow
                label="Звук личных чатов"
                value={prefs.direct.soundId}
                presets={MESSAGE_SOUND_PRESETS}
                customSounds={customSounds}
                playingKey={playingKey}
                previewKey="direct"
                onChange={(soundId) =>
                  updateNotificationPrefs((p) => ({
                    ...p,
                    direct: { ...p.direct, soundId },
                  }))
                }
                onPreview={handlePreviewMessageSound}
              />
              <ToggleRow
                label="Текст сообщения в баннере приложения"
                description="На экране блокировки всегда только «Новое сообщение»"
                checked={prefs.direct.preview}
                onToggle={() =>
                  updateNotificationPrefs((p) => ({
                    ...p,
                    direct: { ...p.direct, preview: !p.direct.preview },
                  }))
                }
              />
            </>
          )}
        </div>

        {/* Группы */}
        <div className="pt-3 border-t border-border-subtle space-y-2.5">
          <p className="text-[12px] font-semibold uppercase tracking-wider text-accent-text">
            Группы
          </p>
          <ToggleRow
            label="Уведомления из групп"
            checked={prefs.group.enabled}
            onToggle={() =>
              updateNotificationPrefs((p) => ({
                ...p,
                group: { ...p.group, enabled: !p.group.enabled },
              }))
            }
          />
          {prefs.group.enabled && (
            <>
              <SoundPickerRow
                label="Звук групп"
                value={prefs.group.soundId}
                presets={MESSAGE_SOUND_PRESETS}
                customSounds={customSounds}
                playingKey={playingKey}
                previewKey="group"
                onChange={(soundId) =>
                  updateNotificationPrefs((p) => ({
                    ...p,
                    group: { ...p.group, soundId },
                  }))
                }
                onPreview={handlePreviewMessageSound}
              />
              <ToggleRow
                label="Текст сообщения в баннере для групп"
                checked={prefs.group.preview}
                onToggle={() =>
                  updateNotificationPrefs((p) => ({
                    ...p,
                    group: { ...p.group, preview: !p.group.preview },
                  }))
                }
              />
            </>
          )}
        </div>

        {/* В приложении */}
        <div className="pt-3 border-t border-border-subtle space-y-3">
          <p className="text-[12px] font-semibold uppercase tracking-wider text-accent-text">
            В приложении
          </p>
          <ToggleRow
            label="Звуки сообщений"
            description="Для входящих из других чатов и фоновой вкладки"
            checked={prefs.inAppSound}
            onToggle={() =>
              updateNotificationPrefs((p) => ({
                ...p,
                inAppSound: !p.inAppSound,
              }))
            }
          />
          <ToggleRow
            label="Тихий звук в открытом чате"
            checked={prefs.inChatSound}
            onToggle={() =>
              updateNotificationPrefs((p) => ({
                ...p,
                inChatSound: !p.inChatSound,
              }))
            }
          />
          <ToggleRow
            label="Звук отправки сообщения"
            checked={prefs.sentSound}
            onToggle={() =>
              updateNotificationPrefs((p) => ({
                ...p,
                sentSound: !p.sentSound,
              }))
            }
          />
          <ToggleRow
            label="Всплывающий баннер сверху"
            description="Показывать уведомления из других чатов при открытом окне"
            checked={prefs.inAppBanner}
            onToggle={() =>
              updateNotificationPrefs((p) => ({
                ...p,
                inAppBanner: !p.inAppBanner,
              }))
            }
          />
          {vibSupported && (
            <ToggleRow
              label="Вибрация при сообщениях"
              checked={prefs.vibrate}
              onToggle={() =>
                updateNotificationPrefs((p) => ({
                  ...p,
                  vibrate: !p.vibrate,
                }))
              }
            />
          )}

          {/* Громкость */}
          <label className="block space-y-1">
            <div className="flex items-center justify-between text-[13px]">
              <span className="text-text-primary font-medium">Громкость уведомлений</span>
              <span className="text-text-secondary tabular-nums">
                {Math.round(prefs.volume * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(prefs.volume * 100)}
              onChange={(e) =>
                updateNotificationPrefs((p) => ({
                  ...p,
                  volume: Number(e.target.value) / 100,
                }))
              }
              className="w-full accent-accent-solid cursor-pointer"
            />
          </label>

          {sinkSupported && outputs.length > 0 && (
            <label className="block space-y-1">
              <span className="text-[12px] text-text-secondary">
                Динамик для звуков уведомлений
              </span>
              <select
                aria-label="Динамик для звуков уведомлений"
                value={prefs.outputDeviceId}
                onChange={(e) =>
                  updateNotificationPrefs((p) => ({
                    ...p,
                    outputDeviceId: e.target.value,
                  }))
                }
                className="w-full h-10 px-3 rounded-xl bg-canvas border border-border-default text-[13.5px] text-text-primary cursor-pointer"
              >
                <option value="">По умолчанию</option>
                {outputs.map((o) => (
                  <option key={o.deviceId} value={o.deviceId}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </section>

      {/* Звонки */}
      <section className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
              Звонки
            </h2>
            <p className="text-[12px] leading-[16px] text-text-secondary">
              Мелодия, громкость, вибрация и поведение входящих вызовов
            </p>
          </div>
          {onOpenCallDevices && (
            <button
              type="button"
              onClick={onOpenCallDevices}
              className="shrink-0 h-9 px-3 rounded-xl bg-surface-elevated border border-border-default text-[12.5px] font-medium text-text-primary hover:bg-canvas cursor-pointer"
            >
              Микрофон и динамик
            </button>
          )}
        </div>

        <SoundPickerRow
          label="Рингтон входящего звонка"
          value={prefs.calls.ringtoneId}
          presets={RINGTONE_PRESETS}
          customSounds={customSounds}
          playingKey={playingKey}
          previewKey="ringtone"
          onChange={(ringtoneId) =>
            updateNotificationPrefs((p) => ({
              ...p,
              calls: { ...p.calls, ringtoneId },
            }))
          }
          onPreview={handlePreviewRingtone}
        />

        <label className="block space-y-1">
          <div className="flex items-center justify-between text-[13px]">
            <span className="text-text-primary font-medium">Громкость звонка</span>
            <span className="text-text-secondary tabular-nums">
              {Math.round(prefs.calls.ringVolume * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(prefs.calls.ringVolume * 100)}
            onChange={(e) =>
              updateNotificationPrefs((p) => ({
                ...p,
                calls: { ...p.calls, ringVolume: Number(e.target.value) / 100 },
              }))
            }
            className="w-full accent-accent-solid cursor-pointer"
          />
        </label>

        <ToggleRow
          label="Плавное нарастание громкости"
          description="Рингтон плавно усиливается за 10 секунд"
          checked={prefs.calls.ringCrescendo}
          onToggle={() =>
            updateNotificationPrefs((p) => ({
              ...p,
              calls: { ...p.calls, ringCrescendo: !p.calls.ringCrescendo },
            }))
          }
        />

        {vibSupported && (
          <div className="flex items-center gap-2">
            <label className="flex-1 min-w-0 flex flex-col gap-1">
              <span className="text-[12px] text-text-secondary">
                Рисунок вибрации звонка
              </span>
              <select
                aria-label="Рисунок вибрации звонка"
                value={prefs.calls.vibrationPatternId}
                onChange={(e) =>
                  updateNotificationPrefs((p) => ({
                    ...p,
                    calls: {
                      ...p.calls,
                      vibrationPatternId: e.target.value as VibrationPatternId,
                    },
                  }))
                }
                className="w-full h-10 px-3 rounded-xl bg-canvas border border-border-default text-[13.5px] text-text-primary cursor-pointer"
              >
                {VIBRATION_PATTERNS.map((vp) => (
                  <option key={vp.id} value={vp.id}>
                    {vp.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={prefs.calls.vibrationPatternId === 'off'}
              onClick={() => vibrateOnce(prefs.calls.vibrationPatternId)}
              aria-label="Проверить вибрацию"
              title="Проверить вибрацию"
              className="shrink-0 self-end w-10 h-10 rounded-xl bg-surface-elevated border border-border-default text-text-primary hover:bg-canvas flex items-center justify-center text-[13px] cursor-pointer disabled:opacity-40"
            >
              ▶
            </button>
          </div>
        )}

        <ToggleRow
          label="Звонки в режиме «Не беспокоить»"
          description="Входящие вызовы пробивают ночной режим"
          checked={prefs.calls.callsBypassDnd}
          onToggle={() =>
            updateNotificationPrefs((p) => ({
              ...p,
              calls: { ...p.calls, callsBypassDnd: !p.calls.callsBypassDnd },
            }))
          }
        />

        <ToggleRow
          label="Звонки в заглушённых чатах"
          description="Сообщения молчат, но звонки продолжают звонить"
          checked={prefs.calls.callsInMutedChats}
          onToggle={() => {
            const next = !prefs.calls.callsInMutedChats;
            updateNotificationPrefs((p) => ({
              ...p,
              calls: { ...p.calls, callsInMutedChats: next },
            }));
            onCallsInMutedChanged?.(next);
          }}
        />

        <ToggleRow
          label="Служебные звуки звонка"
          description="Сигнал соединения, сброса и «занято»"
          checked={prefs.calls.callSounds}
          onToggle={() =>
            updateNotificationPrefs((p) => ({
              ...p,
              calls: { ...p.calls, callSounds: !p.calls.callSounds },
            }))
          }
        />
      </section>

      {/* Мои звуки */}
      <section
        className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3"
        data-testid="custom-sounds-section"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
              Мои звуки
            </h2>
            <p className="text-[12px] leading-[16px] text-text-secondary">
              MP3, OGG, WAV или M4A (до 5 МБ, до 60 с) — можно ставить на сообщения и звонок
            </p>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.mp3,.ogg,.wav,.m4a"
            onChange={(e) => void handleUploadCustomSound(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="shrink-0 h-10 px-3.5 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[13px] font-semibold cursor-pointer disabled:opacity-50"
          >
            {uploading ? 'Загрузка…' : '+ Добавить'}
          </button>
        </div>

        {uploadFeedback && (
          <p className="text-[12px] text-online">{uploadFeedback}</p>
        )}
        {uploadError && (
          <p role="alert" className="text-[12px] text-danger-text">
            {uploadError}
          </p>
        )}

        {customSounds.length === 0 ? (
          <p className="text-[12.5px] text-text-muted py-2">
            Своих звуков пока нет — добавьте любимую мелодию или короткий сигнал.
          </p>
        ) : (
          <ul className="space-y-2">
            {customSounds.map((snd) => {
              const preset = customSoundIdToPreset(snd.id);
              const isPlaying = playingKey === `custom-${snd.id}`;
              return (
                <li
                  key={snd.id}
                  className="p-2.5 rounded-xl bg-canvas border border-border-subtle space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        handlePreviewMessageSound(preset, `custom-${snd.id}`)
                      }
                      aria-label={isPlaying ? 'Стоп' : `Прослушать ${snd.name}`}
                      className="shrink-0 w-9 h-9 rounded-lg bg-surface-elevated border border-border-default flex items-center justify-center text-[12px] text-text-primary cursor-pointer"
                    >
                      {isPlaying ? '■' : '▶'}
                    </button>
                    <div className="min-w-0 flex-1">
                      {renamingId === snd.id ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void renameCustomSound(snd.id, renameDraft).then(() =>
                              setRenamingId(null),
                            );
                          }}
                          className="flex gap-1.5"
                        >
                          <input
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            autoFocus
                            className="flex-1 min-w-0 h-8 px-2 rounded-lg bg-surface border border-border-focus text-[13px] text-text-primary"
                          />
                          <button
                            type="submit"
                            className="px-2 h-8 rounded-lg bg-accent-solid text-white text-[12px] font-semibold cursor-pointer"
                          >
                            Ок
                          </button>
                        </form>
                      ) : (
                        <>
                          <p className="text-[13.5px] font-medium text-text-primary truncate">
                            {snd.name}
                          </p>
                          <p className="text-[11px] text-text-muted tabular-nums">
                            {snd.durationSec} с · {Math.max(1, Math.round(snd.size / 1024))} КБ
                          </p>
                        </>
                      )}
                    </div>
                    {renamingId !== snd.id && (
                      <div className="shrink-0 flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(snd.id);
                            setRenameDraft(snd.name);
                          }}
                          className="px-2 h-8 rounded-lg bg-surface-elevated text-[11.5px] text-text-secondary hover:text-text-primary cursor-pointer"
                        >
                          Изм.
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteSound(snd.id)}
                          aria-label={`Удалить ${snd.name}`}
                          className="px-2 h-8 rounded-lg bg-danger-bg text-[11.5px] text-danger-text hover:bg-danger-solid hover:text-white flex items-center justify-center cursor-pointer"
                        >
                          <CloseIcon className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        updateNotificationPrefs((p) => ({
                          ...p,
                          direct: { ...p.direct, soundId: preset },
                        }))
                      }
                      className={`px-2.5 h-7 rounded-lg text-[11.5px] font-medium cursor-pointer ${
                        prefs.direct.soundId === preset
                          ? 'bg-accent-solid text-white'
                          : 'bg-surface-elevated text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      На личные
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateNotificationPrefs((p) => ({
                          ...p,
                          group: { ...p.group, soundId: preset },
                        }))
                      }
                      className={`px-2.5 h-7 rounded-lg text-[11.5px] font-medium cursor-pointer ${
                        prefs.group.soundId === preset
                          ? 'bg-accent-solid text-white'
                          : 'bg-surface-elevated text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      На группы
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateNotificationPrefs((p) => ({
                          ...p,
                          calls: { ...p.calls, ringtoneId: preset },
                        }))
                      }
                      className={`px-2.5 h-7 rounded-lg text-[11.5px] font-medium cursor-pointer ${
                        prefs.calls.ringtoneId === preset
                          ? 'bg-accent-solid text-white'
                          : 'bg-surface-elevated text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      На звонок
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Не беспокоить + Бейдж */}
      <section className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
              Не беспокоить и счётчик
            </h2>
            {dndActiveNow && (
              <p className="text-[12px] text-warning-text">
                Сейчас активен тихий режим
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() =>
              updateNotificationPrefs((p) => ({
                ...p,
                dnd: {
                  ...p.dnd,
                  until:
                    p.dnd.until && p.dnd.until > Date.now()
                      ? null
                      : computeUntilMorningTs(),
                },
              }))
            }
            className={`shrink-0 h-9 px-3 rounded-xl text-[12.5px] font-semibold cursor-pointer ${
              prefs.dnd.until && prefs.dnd.until > Date.now()
                ? 'bg-warning-bg border border-warning-border text-warning-text'
                : 'bg-surface-elevated border border-border-default text-text-primary hover:bg-canvas'
            }`}
          >
            {prefs.dnd.until && prefs.dnd.until > Date.now()
              ? 'Отменить «до утра»'
              : 'Тихо до утра'}
          </button>
        </div>

        <ToggleRow
          label="Расписание «Не беспокоить»"
          checked={prefs.dnd.enabled}
          onToggle={() =>
            updateNotificationPrefs((p) => ({
              ...p,
              dnd: { ...p.dnd, enabled: !p.dnd.enabled },
            }))
          }
        />

        {prefs.dnd.enabled && (
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-text-secondary">С</span>
              <input
                type="time"
                value={prefs.dnd.from}
                onChange={(e) =>
                  updateNotificationPrefs((p) => ({
                    ...p,
                    dnd: { ...p.dnd, from: e.target.value },
                  }))
                }
                className="h-10 px-3 rounded-xl bg-canvas border border-border-default text-[14px] text-text-primary"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-text-secondary">До</span>
              <input
                type="time"
                value={prefs.dnd.to}
                onChange={(e) =>
                  updateNotificationPrefs((p) => ({
                    ...p,
                    dnd: { ...p.dnd, to: e.target.value },
                  }))
                }
                className="h-10 px-3 rounded-xl bg-canvas border border-border-default text-[14px] text-text-primary"
              />
            </label>
          </div>
        )}

        <div className="pt-2 border-t border-border-subtle">
          <ToggleRow
            label="Учитывать заглушённые чаты в счётчике"
            description="Влияет на цифру на иконке приложения и в заголовке вкладки"
            checked={prefs.badgeIncludeMuted}
            onToggle={() =>
              updateNotificationPrefs((p) => ({
                ...p,
                badgeIncludeMuted: !p.badgeIncludeMuted,
              }))
            }
          />
        </div>
      </section>

      {/* Push на этом устройстве + честные ограничения */}
      <section className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3">
        <ToggleRow
          label="Push-уведомления на этом устройстве"
          description="На экране блокировки только «Новое сообщение» или «Входящий звонок», без текста и имён"
          checked={push.enabled}
          disabled={
            pushBusy ||
            !push.supported ||
            push.iosNeedsStandalone ||
            !push.vapidConfigured
          }
          onToggle={onTogglePush}
        />

        {push.supported && !push.vapidConfigured && (
          <p
            role="alert"
            data-testid="push-vapid-warning"
            className="p-2.5 rounded-xl bg-warning-bg border border-warning-border text-warning-text text-[12px] leading-[17px]"
          >
            На сервере не настроен VAPID-ключ (VITE_VAPID_PUBLIC_KEY) — уведомления при закрытом приложении недоступны
          </p>
        )}

        {push.iosNeedsStandalone && (
          <p className="p-2.5 rounded-xl bg-warning-bg border border-warning-border text-warning-text text-[12px] leading-[17px]">
            На iPhone уведомления работают только в установленном приложении:
            нажмите «Поделиться» → «На экран «Домой»» и откройте Gaziva с
            домашнего экрана.
          </p>
        )}

        {!push.supported && !push.iosNeedsStandalone && (
          <p className="text-[12px] leading-[16px] text-text-muted">
            Этот браузер не поддерживает Web Push уведомления.
          </p>
        )}

        {pushFeedback && (
          <p className="text-[12px] leading-[16px] text-online">{pushFeedback}</p>
        )}
        {pushError && (
          <p role="alert" className="text-[12px] leading-[16px] text-danger-text">
            {pushError}
          </p>
        )}

        <button
          type="button"
          disabled={!push.enabled}
          onClick={onTestPush}
          className="w-full min-h-11 px-4 rounded-xl bg-surface-elevated border border-border-default text-[14px] font-medium text-text-primary hover:bg-canvas disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-not-allowed"
        >
          Отправить тестовое уведомление
        </button>

        <button
          type="button"
          disabled={!push.enabled}
          onClick={() => onServerCallTest?.()}
          data-testid="server-call-push-test"
          className={`w-full min-h-11 px-4 rounded-xl border text-[14px] font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
            serverCallTestPhase !== 'idle'
              ? 'bg-warning-bg border-warning-border text-warning-text hover:opacity-90'
              : 'bg-accent-soft border-accent-solid/45 text-accent-text hover:text-text-primary'
          }`}
        >
          {serverCallTestPhase !== 'idle'
            ? 'Остановить проверку'
            : 'Проверить фоновый звонок (через 5 с)'}
        </button>

        {serverCallTestPhase === 'countdown' && (
          <p
            role="status"
            data-testid="server-call-test-status"
            className="p-2.5 rounded-xl bg-accent-soft border border-accent-solid/45 text-accent-text text-[12px] leading-[17px]"
          >
            Сверните Gaziva или заблокируйте телефон — тестовый звонок через{' '}
            {serverCallTestSecLeft ?? 5} с…
          </p>
        )}

        {serverCallTestPhase === 'ringing' && (
          <p
            role="status"
            data-testid="server-call-test-status"
            className="p-2.5 rounded-xl bg-online/15 border border-online/35 text-online text-[12px] leading-[17px]"
          >
            Идёт тестовый звонок с сервера ({serverCallTestSecLeft ?? 12} с)…
          </p>
        )}

        {/* Честное описание ограничений браузера */}
        <div className="p-3 rounded-xl bg-canvas border border-border-subtle text-[12px] leading-[17px] text-text-secondary space-y-1">
          <p className="font-semibold text-text-primary">
            Как работают звуки в браузере
          </p>
          <p>
            • Свои мелодии и рисунки вибрации работают, пока Gaziva открыта (в активной или фоновой вкладке).
          </p>
          <p>
            • Когда приложение полностью закрыто, браузеры не позволяют играть свой аудиофайл — приходит системное уведомление со звуком ОС (на Android с вибрацией и кнопками «Ответить / Отклонить», на iPhone — стандартное уведомление iOS).
          </p>
          <p>
            • На Android (Xiaomi, Samsung, Honor): удерживайте уведомление Gaziva → включите „Звук“ и „Всплывающие уведомления на экране“, а для Chrome отключите жёсткую экономию заряда.
          </p>
          <p>
            • На компьютере (Windows/macOS) для звонков при закрытом окне включите в Chrome/Edge работу фоновых сервисов в настройках системы браузера.
          </p>
        </div>
      </section>
    </div>
  );
}
