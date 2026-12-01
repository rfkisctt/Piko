export type NotificationItem = { id: string };

export class NotificationCenter<T extends NotificationItem> {
  private readonly capacity: number;
  private readonly entries: T[] = [];
  private readonly seen = new Set<string>();
  private readonly unread = new Set<string>();

  constructor(capacity = 30) {
    this.capacity = capacity;
  }

  get items(): readonly T[] {
    return this.entries;
  }

  get unreadCount(): number {
    return this.unread.size;
  }

  add(item: T): boolean {
    if (this.seen.has(item.id)) return false;
    this.seen.add(item.id);
    this.unread.add(item.id);
    this.entries.unshift(item);
    for (const dropped of this.entries.splice(this.capacity)) {
      this.unread.delete(dropped.id);
    }
    return true;
  }

  isUnread(id: string): boolean {
    return this.unread.has(id);
  }

  markRead(): void {
    this.unread.clear();
  }

  clear(): void {
    this.entries.length = 0;
    this.unread.clear();
  }
}
