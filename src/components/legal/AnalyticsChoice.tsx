import { Button } from '@/components/ui/button';
import { useTranslations } from 'use-intl';
import { useSyncExternalStore } from 'react';
import { isConsentPageOnly, onConsentChange, readConsent, setConsent } from '@/lib/marketing/capture';

export function AnalyticsChoice() {
  const t = useTranslations('Legal.choice');
  // undefined until the browser has been read.
  const choice = useSyncExternalStore(onConsentChange, readConsent, () => undefined);
  const pageOnly = useSyncExternalStore(onConsentChange, isConsentPageOnly, () => false);
  if (choice === undefined) return null;
  const on = choice === 'yes';
  const status = pageOnly ? (on ? 'pageOnlyOn' : 'pageOnlyOff') : (on ? 'on' : 'off');
  return (
    <p className="mt-2">
      {t(status)}{' '}
      <Button type="button" variant="link" className="h-auto max-w-full whitespace-normal p-0 text-left text-base underline pointer-coarse:min-h-11" onClick={() => setConsent(on ? 'no' : 'yes')}>
        {t(on ? 'turnOff' : 'turnOn')}
      </Button>
    </p>
  );
}
