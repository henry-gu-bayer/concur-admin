function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
}

export function environmentLabel(entityId = ''): string {
  return slug(entityId).replace(/-production$/, '-prod') || 'unknown';
}

export function configurationFileName(groupName: string, startedAt: string, entityId: string): string {
  const date = /^\d{4}-\d{2}-\d{2}/.test(startedAt) ? startedAt.slice(0, 10) : new Date(startedAt).toISOString().slice(0, 10);
  return `${slug(groupName) || 'configuration'}-${environmentLabel(entityId)}-${date}.json`;
}
