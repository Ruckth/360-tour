import Link from '@/platform/link';
import { useLocale, useTranslations } from 'use-intl';
import type { ReactNode } from 'react';
import { directLateCheckout, FREE_ARRIVAL_PICKUP_MIN_NIGHTS, REMEMBER_ME_DAYS } from 'convex/shared/guestPolicy';
import { localizeHref } from '@/i18n/routing';
import { usePublicPaymentMethods, useRememberMeOffered } from '@/lib/booking/guest-switches';
import { useGuestFacts, type GuestFacts } from '@/lib/booking/use-guest-facts';
import { useResortContact } from '@/components/global/ResortContact';
import { AnalyticsChoice } from './AnalyticsChoice';

/** `initialFacts`: the guest facts the Terms route read on the server (null when that read failed). */
export function LegalPage({ kind, initialFacts }: { kind: 'privacy' | 'terms'; initialFacts?: GuestFacts | null }) {
  const t = useTranslations('Legal');
  const g = useTranslations('GuestPolicy');
  const locale = useLocale();
  const facts = useGuestFacts(initialFacts);
  // The demonstration-resort disclosure belongs to demo mode only (the default); live mode never shows it.
  // Terms are published only for a known mode: without the facts the page says they are unavailable.
  const demo = facts?.siteMode === 'demo';
  const privacy = kind === 'privacy';
  const { email } = useResortContact();
  const mail = (chunks: ReactNode) => <a className="underline" href={`mailto:${email}`}>{chunks}</a>;
  const heading = 'mb-2 scroll-mt-24 text-xl font-semibold text-foreground';
  const sections = privacy
    ? [
        ['information', t('privacy.collectTitle')],
        ['offers', g('privacy.offersTitle')],
        ['measurement', t('privacy.measurementTitle')],
        ['your-choices', t('privacy.choicesTitle')],
      ]
    : !facts ? [] : [
        ...(demo ? [['status', t('terms.statusTitle')]] : []),
        ['prices', g('terms.pricesTitle')],
        ['booking', g('terms.holdTitle')],
        ['cancellation', g('terms.cancellationTitle')],
      ];
  return <article className="mx-auto max-w-3xl px-5 py-20 text-foreground">
    <h1 id="legal-title" className="font-serif text-4xl font-semibold">{t(privacy ? 'privacy.title' : 'terms.title')}</h1>
    <p className="mt-4 text-sm text-muted-foreground">{t('lastUpdated')}</p>
    <nav aria-labelledby="legal-title" className="mt-3 flex flex-wrap gap-x-4">
      {[...sections, ['contact', t('contactTitle')]].map(([id, label]) => (
        <a key={id} href={`#${id}`} className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4">{label}</a>
      ))}
    </nav>
    <div className="mt-8 space-y-7 leading-relaxed text-muted-foreground">
      {privacy ? <>
        <section><h2 id="information" tabIndex={-1} className={heading}>{t('privacy.collectTitle')}</h2><p>{t('privacy.collectBody')}</p></section>
        <section><h2 className={heading}>{t('privacy.useTitle')}</h2><p>{t('privacy.useBody')}</p></section>
        <section><h2 id="offers" tabIndex={-1} className={heading}>{g('privacy.offersTitle')}</h2><p>{g('privacy.offersBody')}</p></section>
        <RememberedDetails heading={heading} />
        <section><h2 id="measurement" tabIndex={-1} className={heading}>{t('privacy.measurementTitle')}</h2><p>{t('privacy.measurementTab')}</p><p className="mt-3">{t('privacy.measurementConsent')}</p></section>
        <section><h2 className={heading}>{t('privacy.sharingTitle')}</h2><p>{t('privacy.sharingBody')}</p></section>
        <section><h2 id="your-choices" tabIndex={-1} className={heading}>{t('privacy.choicesTitle')}</h2><p>{t('privacy.choicesRequests')}</p><p className="mt-3">{t('privacy.choicesMeasurement')}</p><AnalyticsChoice /></section>
        <section><h2 id="contact" tabIndex={-1} className={heading}>{t('contactTitle')}</h2><p>{t.rich('privacy.contact', { email, link: mail })}</p></section>
      </> : <>
        {!facts ? <p role="status" data-testid="terms-unavailable">{g('terms.unavailable')}</p> : <>
          {demo ? <section><h2 id="status" tabIndex={-1} className={heading}>{t('terms.statusTitle')}</h2><p>{t('terms.statusBody')}</p></section> : null}
          <TermsPolicy heading={heading} facts={facts} />
        </>}
        <section><h2 id="contact" tabIndex={-1} className={heading}>{t('contactTitle')}</h2><p>{t.rich('terms.contact', { email, link: mail })}</p></section>
      </>}
    </div>
    <p className="mt-10"><Link className="underline" href={localizeHref('/', locale)}>{t('returnHome')}</Link></p>
  </article>;
}

/**
 * The remember-me section: shown exactly while the booking form offers the tick (the same live
 * `rememberGuestDetails` switch), so the owner has one switch. Hidden until it answers, so the
 * server-rendered page leaves it out and it appears once the switch answers on.
 */
function RememberedDetails({ heading }: { heading: string }) {
  const g = useTranslations('GuestPolicy');
  const offered = useRememberMeOffered();
  if (!offered) return null;
  return <section><h2 id="remembered" tabIndex={-1} className={heading}>{g('privacy.rememberTitle')}</h2>
    <p>{g('privacy.rememberBody', { rememberMe: g('consent.rememberMe'), forgetMe: g('consent.forgetMe'), days: REMEMBER_ME_DAYS })}</p></section>;
}

/**
 * Prices, holds, arrival, cancellation and changes, from the guest facts (Settings): the same hold
 * minutes, times, perks and cancellation text the booking summary and the concierge use.
 */
function TermsPolicy({ heading, facts }: { heading: string; facts: GuestFacts }) {
  const g = useTranslations('GuestPolicy');
  const policy = facts.policy;
  // Said only while guests are offered card.
  const card = usePublicPaymentMethods().includes('card');
  const lateCheckout = directLateCheckout(policy.checkOutLocal);
  return <>
    <section><h2 id="prices" tabIndex={-1} className={heading}>{g('terms.pricesTitle')}</h2>
      {facts.allInRates ? <p className="mb-3">{g('terms.pricesAllIn')}</p> : null}
      <p>{g('terms.pricesBody')}</p></section>
    <section><h2 id="booking" tabIndex={-1} className={heading}>{g('terms.holdTitle')}</h2>
      <p>{g('terms.holdQuote')}</p>
      <p className="mt-3">{g('terms.holdMinutes', { minutes: policy.newStayHoldMinutes })}</p>
      {card ? <p className="mt-3">{g('terms.holdPay')}</p> : null}
      <p className="mt-3">{g('terms.holdEnds')}</p>
      <p className="mt-3">{g('terms.holdConfirmed')}</p></section>
    <section><h2 id="arrival" tabIndex={-1} className={heading}>{g('terms.arrivalTitle')}</h2>
      <p>{g('terms.arrivalTimes', { checkIn: policy.checkInLocal, checkOut: policy.checkOutLocal })}</p>
      {lateCheckout ? <p className="mt-3">{g('terms.arrivalLateCheckout', { time: lateCheckout })}</p> : null}
      <p className="mt-3">{g('terms.arrivalPickup', { nights: FREE_ARRIVAL_PICKUP_MIN_NIGHTS })}</p></section>
    <section><h2 id="cancellation" tabIndex={-1} className={heading}>{g('terms.cancellationTitle')}</h2>
      {policy.cancellationText === null ? <p>{g('terms.cancellationNone')}</p>
        : <><p>{g('terms.cancellationIntro')}</p>
          <blockquote data-testid="cancellation-text" className="mt-2 whitespace-pre-line border-l-2 border-gold pl-4 text-foreground">{policy.cancellationText}</blockquote></>}
      <p className="mt-3">{g('terms.cancellationKept')}</p>
      <p className="mt-3">{g('terms.cancellationRequest')}</p></section>
    <section><h2 id="changes" tabIndex={-1} className={heading}>{g('terms.changesTitle')}</h2><p>{g('terms.changesBody')}</p></section>
  </>;
}
