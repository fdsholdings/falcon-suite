export const DEFAULT_MAX_FILE_CHARS = 20_000;

export type WorkspaceFile = {
	name: string;
	content: string;
};

export function truncationMarker(name: string, limit: number): string {
	return `[${name} truncated at ${limit} characters. Full file on disk.]`;
}

/**
 * Injects one workspace file whole, or cuts it at the per-file limit and appends
 * one marker next to that file. A file cut at one place never warns globally.
 */
export function renderWorkspaceFile(
	file: WorkspaceFile | undefined | null,
	limit: number = DEFAULT_MAX_FILE_CHARS
): string {
	if (!file || typeof file.content !== 'string' || file.content.length === 0) return '';
	const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_MAX_FILE_CHARS;
	if (file.content.length <= max) return file.content;
	return `${file.content.slice(0, max)}\n\n${truncationMarker(file.name, max)}`;
}
