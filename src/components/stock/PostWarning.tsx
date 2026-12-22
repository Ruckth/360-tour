/** Above the post button, for as long as nobody knows whether a post that got no answer went through. */
export function PostWarning({ children }: { children: string }) {
  return <span role="alert" className="block text-xs font-medium text-amber-700 dark:text-amber-300">{children}</span>;
}
