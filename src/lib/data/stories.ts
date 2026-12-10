export function getPropertyTagline(propertyId: string): string {
	const taglines: Record<string, string> = {
		'pool-villa': 'Where mornings begin with a private dip under open skies',
		'garden-suite': 'A quiet corner of the island, wrapped in green',
		penthouse: 'Wake among soft light, warm wood, and treetop windows'
	};
	return taglines[propertyId] ?? '';
}
