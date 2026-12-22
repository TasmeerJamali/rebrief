import { describe, expect, it } from 'vitest';
import { approve, check, revise, uniqueLine, save, read } from '../../relay/ledger';
import { compare } from '../../relay/compare';

describe('decision boundary between a source and the planner', () => {
  it('approves only an exact, unique complete line', () => {
    expect(uniqueLine('approved\napproved', 'approved')).toBe(false);
    expect(uniqueLine('Never ship Android', 'ship Android')).toBe(false);
    expect(uniqueLine('user\nowner', 'user\nowner')).toBe(false);
    expect(uniqueLine('mail\r\nKeep 10 rows.', 'Keep 10 rows.')).toBe(true);
  });
  it('withholds all text when the revision changes, even if the approved line is intact', async () => {
    const book = await approve('Keep 7 days.\nlocal only', 'Keep 7 days.', 'personal');
    expect(await check(book)).toEqual({ state: 'current', decision: 'Keep 7 days.', revision: 1 });
    const changed = await revise(book, 'Keep 7 days.\nMore private details.');
    expect(await check(changed)).toEqual({ state: 'stale' });
    const fresh = await approve(changed.revisions.at(-1)!.content, 'Keep 7 days.', 'personal', changed);
    expect(await check(fresh)).toEqual({ state: 'current', decision: 'Keep 7 days.', revision: 2 });
  });
  it('withholds missing or inconsistent evidence', async () => {
    const book = await approve('A decision', 'A decision', 'personal');
    expect(await check()).toEqual({ state: 'unavailable' });
    expect(await check({ ...book, revisions: [{ ...book.revisions[0]!, content: 'Changed' }] })).toEqual(
      { state: 'unavailable' },
    );
    expect(await check({ ...book, snapshots: [{ ...book.snapshots[0]!, goal: 'Changed' }] })).toEqual({
      state: 'unavailable',
    });
  });
  it('prevents an old editor from replacing an approval in another window', async () => {
    const initial = await approve('A', 'A', 'personal');
    await save('personal', undefined, initial);
    const updated = await revise(initial, 'B');
    await save('personal', initial, updated);
    await expect(save('personal', initial, undefined)).rejects.toThrow(/another window/);
    expect((await read('personal'))?.version).toBe(updated.version);
    await save('personal', updated, undefined);
  });
  it.each([
    ['Keep logs for 90 days.', 'Keep logs for 7 days.'],
    ['Send a digest', 'Do not send a digest'],
    ['Ship Monday.', 'Ship Monday!'],
    ['دو دن', 'تین دن'],
    ['Delete\naccount', 'Delete account'],
  ])('reconstructs both exact wordings for %s', (left, right) => {
    const pieces = compare(left, right);
    expect(
      pieces
        .filter((x) => x.kind !== 'added')
        .map((x) => x.value)
        .join(''),
    ).toBe(left);
    expect(
      pieces
        .filter((x) => x.kind !== 'removed')
        .map((x) => x.value)
        .join(''),
    ).toBe(right);
  });
});
