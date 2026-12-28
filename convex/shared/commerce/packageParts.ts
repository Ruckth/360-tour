import type { Doc } from '../../_generated/dataModel';

type Line = Pick<Doc<'orderLines'>, 'saleSnapshot' | 'packageChoices'>;

/** The variant a package content takes from stock: the fixed one, or the one chosen for this row. */
export function packageContentVariant(line: Line, content: Doc<'packageVersions'>['contents'][number]) {
  if (content.kind === 'product') return content.variantId;
  if (content.kind === 'chooseProduct') return (line.saleSnapshot?.chosenVariants ?? line.packageChoices)?.find(choice => choice.contentKey === content.contentKey)?.variantId;
  return undefined;
}
