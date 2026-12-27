/**
 * Reads one booking or message of many: when it fails, the others still get theirs. Logs which one and a fixed
 * code, never the error's own words, which can hold a guest's. Only for reading: what was written before a
 * caught error stays written.
 */
export async function safely<T>(event: string, id: string, read: () => Promise<T>): Promise<T | null> {
	try {
		return await read();
	} catch {
		console.error(JSON.stringify({ event, id }));
		return null;
	}
}
