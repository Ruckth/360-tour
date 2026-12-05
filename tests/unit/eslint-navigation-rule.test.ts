// navigation/no-effect-url-writes: a URL write from an effect (or a timer or promise it started) must
// pass onlyWhileOn, so a page still on screen can't abort the navigation that is leaving it.
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, it } from 'vitest';
import navigation from '../../scripts/eslint-navigation.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
});
const options = [{ helpers: ['updateParams', 'updateSearch'] }];
const error = (name: string) => ({ messageId: 'effectWrite', data: { name } });

tester.run('no-effect-url-writes', navigation.rules['no-effect-url-writes'], {
  valid: [
    // The page's own path: dropped once the router has left it.
    { code: 'useEffect(() => { if (stale) router.replace("/admin/hotel", { scroll: false, onlyWhileOn: "/admin/hotel" }); }, [stale]);', options },
    { code: 'useEffect(() => { const timer = setTimeout(() => router.push(href, { onlyWhileOn: path }), 300); return () => clearTimeout(timer); });', options },
    { code: 'useEffect(() => { void open().then((id) => router.replace(orderPath(id), { "onlyWhileOn": "/admin/checkout" })); }, [open]);', options },
    { code: 'useEffect(() => { updateSearch({ transferId }, { onlyWhileOn: "/admin/stock/expansion" }); }, [transferId]);', options },
    // Event handlers and render code are not effects.
    { code: 'const onClick = () => router.push("/admin/hotel");', options },
    { code: 'function Page() { return <button onClick={() => router.replace("/admin/chats")}>Chats</button>; }', options },
    { code: 'const select = useCallback((id) => updateParams({ session: id }), [updateParams]);', options },
    // Only routers' methods and the configured helpers are URL writes.
    { code: 'useEffect(() => { rows.push(row); text.replace("a", "b"); }, [row]);', options },
    { code: 'useEffect(() => { updateParams({ session }); }, [session]);' },
    // A router from useRouter() under another name, scoped to its page; a value that isn't a router.
    { code: 'function Page() { const nav = useRouter(); useEffect(() => nav.replace(href, { onlyWhileOn }), [nav]); }', options },
    { code: 'function Page() { const list = useList(); useEffect(() => { list.push(item); }, [list]); }', options },
  ],
  invalid: [
    { code: 'useEffect(() => { if (noVip) router.replace(viewPath("all")); }, [noVip, router]);', options, errors: [error('router.replace')] },
    { code: 'useLayoutEffect(function () { router.push("/admin/today"); });', options, errors: [error('router.push')] },
    { code: 'React.useEffect(() => { void router.navigate({ href: "/admin/today" }); }, []);', options, errors: [error('router.navigate')] },
    { code: 'useEffect(() => { props.router.replace(href, { scroll: false, ignoreBlocker: true }); }, [href]);', options, errors: [error('router.replace')] },
    // Timers, listeners and promise callbacks an effect starts run later, while another page may be loading.
    { code: 'useEffect(() => { const timer = window.setTimeout(() => { updateParams({ q }); }, 300); return () => clearTimeout(timer); }, [q]);', options, errors: [error('updateParams')] },
    { code: 'useEffect(() => { void open().then(({ orderId }) => router.replace(orderPath(orderId))); }, [open]);', options, errors: [error('router.replace')] },
    { code: 'useEffect(() => { updateSearch({ new: undefined }); updateParams({ session: first }); }, [first]);', options, errors: [error('updateSearch'), error('updateParams')] },
    // An options object without onlyWhileOn doesn't count; neither does one passed by reference.
    { code: 'useEffect(() => { router.replace(href, options); }, [href]);', options, errors: [error('router.replace')] },
    // A router from useRouter() under any name.
    { code: 'function Page() { const nav = useRouter(); useEffect(() => nav.replace(href), [nav]); }', options, errors: [error('nav.replace')] },
    { code: 'function Page() { const go = React.useRouter(); useEffect(() => { setTimeout(() => go.push("/admin/today")); }, [go]); }', options, errors: [error('go.push')] },
    // An onlyWhileOn that names nothing drops nothing; nor does one outside the options argument.
    { code: 'useEffect(() => { router.replace(href, { onlyWhileOn: undefined }); }, [href]);', options, errors: [error('router.replace')] },
    { code: 'useEffect(() => { router.replace(href, { scroll: false, onlyWhileOn: null }); }, [href]);', options, errors: [error('router.replace')] },
    { code: 'useEffect(() => { updateSearch({ transferId }, { onlyWhileOn: void 0 }); }, [transferId]);', options, errors: [error('updateSearch')] },
    { code: 'useEffect(() => { void router.navigate({ href, onlyWhileOn: "/admin/hotel" }); }, [href]);', options, errors: [error('router.navigate')] },
  ],
});
