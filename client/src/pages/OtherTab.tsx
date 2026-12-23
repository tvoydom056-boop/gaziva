import { AppShell } from '../components/AppShell';
import { LogoMark } from '../components/LogoMark';

interface OtherTabPageProps {
  onRetry: () => void;
}

export function OtherTabPage({ onRetry }: OtherTabPageProps) {
  return (
    <AppShell variant="centered">
      <div className="flex flex-col items-center text-center">
        <LogoMark size={48} />
        <h1 className="mt-4 text-[22px] leading-[28px] font-semibold tracking-[-0.015em] text-text-primary">
          Gaziva открыта в другой вкладке
        </h1>
        <p className="mt-2 text-[14px] leading-[20px] text-text-secondary">
          Чтобы защитить локальную базу ключей шифрования от повреждения, одновременно
          может работать только одна вкладка приложения.
        </p>
        <p className="mt-2 text-[13px] leading-[18px] text-text-muted">
          Закройте другую вкладку с Gaziva и нажмите кнопку ниже.
        </p>

        <button
          type="button"
          onClick={onRetry}
          className="mt-6 w-full h-12 rounded-xl bg-accent-solid hover:bg-accent-hover active:bg-accent-active text-text-primary text-[15px] font-semibold transition-colors cursor-pointer"
        >
          Проверить снова
        </button>
      </div>
    </AppShell>
  );
}
