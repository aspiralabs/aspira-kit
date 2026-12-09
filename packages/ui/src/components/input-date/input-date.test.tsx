/// <reference types="@testing-library/jest-dom" />
import * as React from 'react';
import { act, configure, fireEvent, getConfig, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { InputDate } from './input-date.js';
import { Form } from '../form/index.js';
import { Button } from '../button/index.js';

// Typing into an imask-wrapped input requires firing on the underlying input element.
const typeInto = (el: HTMLElement, value: string) => {
    fireEvent.input(el, { target: { value } });
};

const getInput = (container: HTMLElement) => container.querySelector('input') as HTMLInputElement;

const sameDay = (date: unknown, y: number, m: number, d: number) =>
    date instanceof Date && date.getFullYear() === y && date.getMonth() === m && date.getDate() === d;

// A render loop between InputDate and its mask runs inside React's passive effects, which React
// does not always cut off, so the test would hang instead of failing. The Profiler counts commits
// and throws past a bound that no settled mount comes near.
const MAX_COMMITS = 50;
function LoopGuard({ children }: { children: React.ReactNode }) {
    const commits = React.useRef(0);
    return (
        <React.Profiler
            id="loop-guard"
            onRender={() => {
                commits.current += 1;
                if (commits.current > MAX_COMMITS) {
                    throw new Error(`Render loop: more than ${MAX_COMMITS} commits`);
                }
            }}
        >
            {children}
        </React.Profiler>
    );
}

// A parent that owns the date, the way a page or a form library does.
function ControlledDate({
    initial,
    onChange,
    onValueChange,
}: {
    initial?: Date;
    onChange?: (d: Date | undefined) => void;
    onValueChange?: (d: Date | undefined) => void;
}) {
    const [value, setValue] = React.useState<Date | undefined>(initial);
    const shown = value?.toDateString() ?? 'none';
    return (
        <>
            <InputDate
                label="Birthday"
                value={value}
                onChange={(d) => {
                    onChange?.(d);
                    setValue(d);
                }}
                onValueChange={onValueChange}
            />
            <button type="button" onClick={() => setValue(new Date(2001, 1, 3))}>
                Set from parent
            </button>
            <output data-testid="parent-value">{shown}</output>
        </>
    );
}

describe('InputDate', () => {
    describe('rendering', () => {
        it('renders the label', () => {
            render(<InputDate label="Birthday" />);
            expect(screen.getByText('Birthday')).toBeInTheDocument();
        });

        it('renders the placeholder = format by default', () => {
            const { container } = render(<InputDate label="Birthday" />);
            const input = container.querySelector('input') as HTMLInputElement;
            expect(input.placeholder).toBe('MM/DD/YYYY');
        });

        it('renders a calendar trigger button', () => {
            render(<InputDate label="Birthday" />);
            expect(screen.getByRole('button', { name: /Open calendar/ })).toBeInTheDocument();
        });

        it('starts empty when no value/defaultValue is provided', () => {
            const { container } = render(<InputDate label="Birthday" />);
            const input = container.querySelector('input') as HTMLInputElement;
            expect(input.value).toBe('');
        });

        it('displays the formatted defaultValue', () => {
            const { container } = render(
                <InputDate label="Birthday" defaultValue={new Date(1990, 5, 15)} />,
            );
            const input = container.querySelector('input') as HTMLInputElement;
            // dayjs formats as 06/15/1990 for month=5 (June)
            expect(input.value).toBe('06/15/1990');
        });
    });

    describe('uncontrolled', () => {
        it('emits a Date when a full valid date is typed', () => {
            const onChange = vi.fn();
            const { container } = render(
                <InputDate label="Birthday" onValueChange={onChange} />,
            );
            const input = container.querySelector('input') as HTMLInputElement;
            typeInto(input, '03/14/2021');

            // Final emission should be a Date for 2021-03-14
            const last = onChange.mock.calls.at(-1)?.[0];
            expect(last).toBeInstanceOf(Date);
            expect((last as Date).getFullYear()).toBe(2021);
            expect((last as Date).getMonth()).toBe(2); // 0-indexed
            expect((last as Date).getDate()).toBe(14);
        });

        it('does not emit a Date while the typed string is not a complete valid date', () => {
            const onChange = vi.fn();
            const { container } = render(
                <InputDate label="Birthday" onValueChange={onChange} />,
            );
            const input = container.querySelector('input') as HTMLInputElement;
            typeInto(input, '03/14/202'); // incomplete year
            // onValueChange may fire with undefined for empty/intermediate states on mount or
            // reset — what matters is that no Date instance was emitted for the partial string.
            const emittedDates = onChange.mock.calls
                .map((c) => c[0])
                .filter((v) => v instanceof Date);
            expect(emittedDates).toHaveLength(0);
        });

        it('emits undefined when the input is cleared', () => {
            const onChange = vi.fn();
            const { container } = render(
                <InputDate
                    label="Birthday"
                    defaultValue={new Date(2020, 0, 1)}
                    onValueChange={onChange}
                />,
            );
            const input = container.querySelector('input') as HTMLInputElement;
            typeInto(input, '');
            expect(onChange).toHaveBeenLastCalledWith(undefined);
        });
    });

    describe('controlled', () => {
        it('reflects the value prop', () => {
            const { container, rerender } = render(
                <InputDate
                    label="Birthday"
                    value={new Date(1990, 5, 15)}
                    onValueChange={() => {}}
                />,
            );
            const input = container.querySelector('input') as HTMLInputElement;
            expect(input.value).toBe('06/15/1990');

            rerender(
                <InputDate
                    label="Birthday"
                    value={new Date(2000, 0, 1)}
                    onValueChange={() => {}}
                />,
            );
            expect(input.value).toBe('01/01/2000');
        });

        it('calls onValueChange when a valid date is typed', () => {
            const onChange = vi.fn();
            const { container } = render(
                <InputDate
                    label="Birthday"
                    value={undefined}
                    onValueChange={onChange}
                />,
            );
            const input = container.querySelector('input') as HTMLInputElement;
            typeInto(input, '07/20/1999');
            const last = onChange.mock.calls.at(-1)?.[0];
            expect((last as Date).toISOString()).toBe(new Date(1999, 6, 20).toISOString());
        });
    });

    describe('bounds', () => {
        it('sets an out-of-range error when typed date is before fromDate', () => {
            const { container } = render(
                <InputDate
                    label="In the next 30 days"
                    fromDate={new Date(2024, 0, 1)}
                    toDate={new Date(2024, 11, 31)}
                />,
            );
            const input = container.querySelector('input') as HTMLInputElement;
            typeInto(input, '12/31/2023');
            // Input paints a destructive border + renders the error message when error prop is set.
            expect(input.className).toContain('border-destructive');
            expect(screen.getByText(/Date must be between/i)).toBeInTheDocument();
        });

        it('does not set an error for in-range dates', () => {
            const { container } = render(
                <InputDate
                    label="In the next 30 days"
                    fromDate={new Date(2024, 0, 1)}
                    toDate={new Date(2024, 11, 31)}
                />,
            );
            const input = container.querySelector('input') as HTMLInputElement;
            typeInto(input, '06/15/2024');
            expect(input.className.split(' ')).not.toContain('border-destructive');
        });
    });

    describe('form integration (via <Form>)', () => {
        it('submits a Date payload under the name key', async () => {
            const onSubmit = vi.fn();
            const schema = z.object({ birthdate: z.date() });
            const defaults = { birthdate: new Date(1990, 5, 15) };

            const { container } = render(
                <Form schema={schema} defaultValues={defaults} onSubmit={onSubmit}>
                    <InputDate name="birthdate" label="Birthday" />
                    <Button type="submit">Submit</Button>
                </Form>,
            );

            // Submit with initial default
            fireEvent.click(screen.getByText('Submit'));
            await waitFor(() => {
                const first = onSubmit.mock.calls.at(0)?.[0];
                expect(first?.birthdate).toBeInstanceOf(Date);
                expect((first.birthdate as Date).getFullYear()).toBe(1990);
            });

            // Type a new date, submit again
            const input = container.querySelector('input') as HTMLInputElement;
            typeInto(input, '12/25/2000');
            fireEvent.click(screen.getByText('Submit'));
            await waitFor(() => {
                const last = onSubmit.mock.calls.at(-1)?.[0];
                expect((last.birthdate as Date).getFullYear()).toBe(2000);
                expect((last.birthdate as Date).getMonth()).toBe(11);
                expect((last.birthdate as Date).getDate()).toBe(25);
            });
        });

        it('paints the Input destructive state when zod validation fails', async () => {
            const schema = z.object({
                birthdate: z.date({ error: () => 'Pick a date' }),
            });
            const defaults = { birthdate: undefined as unknown as Date };

            const { container } = render(
                <Form schema={schema} defaultValues={defaults} onSubmit={() => {}}>
                    <InputDate name="birthdate" label="Birthday" />
                    <Button type="submit">Submit</Button>
                </Form>,
            );

            fireEvent.click(screen.getByText('Submit'));
            await waitFor(() => {
                const input = container.querySelector('input') as HTMLInputElement;
                expect(input.className).toContain('border-destructive');
            });
        });

        it('is disabled while Form pending={true}', () => {
            const schema = z.object({ birthdate: z.date().optional() });
            const { container } = render(
                <Form
                    schema={schema}
                    defaultValues={{ birthdate: undefined }}
                    pending
                    onSubmit={() => {}}
                >
                    <InputDate name="birthdate" label="Birthday" />
                    <Button type="submit">Submit</Button>
                </Form>,
            );
            const input = container.querySelector('input') as HTMLInputElement;
            expect(input).toBeDisabled();
            expect(screen.getByRole('button', { name: /Open calendar/ })).toBeDisabled();
        });
    });

    describe('controlled with an initial date', () => {
        let consoleError: ReturnType<typeof vi.spyOn>;
        beforeEach(() => {
            consoleError = vi.spyOn(console, 'error');
        });
        afterEach(() => {
            consoleError.mockRestore();
        });

        const expectNoUpdateDepthError = () => {
            const loopErrors = consoleError.mock.calls.filter((args: unknown[]) =>
                args.some((a) => String(a).includes('Maximum update depth')),
            );
            expect(loopErrors).toHaveLength(0);
        };

        it('renders the date without a render loop', () => {
            const onChange = vi.fn();
            const { container } = render(
                <LoopGuard>
                    <ControlledDate initial={new Date(1990, 5, 15)} onChange={onChange} />
                </LoopGuard>,
            );
            expect(getInput(container).value).toBe('06/15/1990');
            expect(onChange).not.toHaveBeenCalled();
            expectNoUpdateDepthError();
        });

        it('renders the date without a render loop under React.StrictMode', () => {
            const onChange = vi.fn();
            const { container } = render(
                <React.StrictMode>
                    <LoopGuard>
                        <ControlledDate initial={new Date(1990, 5, 15)} onChange={onChange} />
                    </LoopGuard>
                </React.StrictMode>,
            );
            expect(getInput(container).value).toBe('06/15/1990');
            // Mounting must not clear the parent's date.
            expect(onChange).not.toHaveBeenCalled();
            expect(screen.getByTestId('parent-value')).toHaveTextContent('Fri Jun 15 1990');
            expectNoUpdateDepthError();
        });

        it('follows a value set by the parent', async () => {
            const user = userEvent.setup();
            const onChange = vi.fn();
            const { container } = render(
                <React.StrictMode>
                    <LoopGuard>
                        <ControlledDate initial={new Date(1990, 5, 15)} onChange={onChange} />
                    </LoopGuard>
                </React.StrictMode>,
            );
            await user.click(screen.getByText('Set from parent'));
            expect(getInput(container).value).toBe('02/03/2001');
            expect(onChange).not.toHaveBeenCalled();
            expectNoUpdateDepthError();
        });

        it('fires onChange once when a new valid date is typed', () => {
            const onChange = vi.fn();
            const { container } = render(
                <React.StrictMode>
                    <LoopGuard>
                        <ControlledDate initial={new Date(1990, 5, 15)} onChange={onChange} />
                    </LoopGuard>
                </React.StrictMode>,
            );
            typeInto(getInput(container), '12/25/2000');
            expect(onChange).toHaveBeenCalledTimes(1);
            expect(sameDay(onChange.mock.calls[0]?.[0], 2000, 11, 25)).toBe(true);
            expect(getInput(container).value).toBe('12/25/2000');
            expectNoUpdateDepthError();
        });

        it('clears to undefined when the text is selected and Backspace is pressed', async () => {
            const user = userEvent.setup();
            const onChange = vi.fn();
            const onValueChange = vi.fn();
            const { container } = render(
                <LoopGuard>
                    <ControlledDate
                        initial={new Date(1990, 5, 15)}
                        onChange={onChange}
                        onValueChange={onValueChange}
                    />
                </LoopGuard>,
            );
            const input = getInput(container);
            await user.tripleClick(input);
            await user.keyboard('{Backspace}');

            expect(input.value).toBe('');
            expect(onChange).toHaveBeenCalledTimes(1);
            expect(onChange).toHaveBeenLastCalledWith(undefined);
            expect(onValueChange).toHaveBeenCalledTimes(1);
            expect(onValueChange).toHaveBeenLastCalledWith(undefined);
            expect(screen.getByTestId('parent-value')).toHaveTextContent('none');
            expectNoUpdateDepthError();
        });

        it('clears to undefined when the selected day is clicked again in the calendar', async () => {
            const user = userEvent.setup();
            const onChange = vi.fn();
            const onValueChange = vi.fn();
            const { container } = render(
                <LoopGuard>
                    <ControlledDate
                        initial={new Date(1990, 5, 15)}
                        onChange={onChange}
                        onValueChange={onValueChange}
                    />
                </LoopGuard>,
            );
            await user.click(screen.getByRole('button', { name: /Open calendar/ }));
            const selectedDay = document.querySelector(
                'button[data-selected-single="true"]',
            ) as HTMLButtonElement;
            expect(selectedDay).toHaveTextContent('15');
            await user.click(selectedDay);

            expect(onChange).toHaveBeenLastCalledWith(undefined);
            expect(onValueChange).toHaveBeenLastCalledWith(undefined);
            expect(getInput(container).value).toBe('');
            expect(screen.getByTestId('parent-value')).toHaveTextContent('none');
        });
    });

    describe('uncontrolled with a defaultValue', () => {
        it('types a new date and then clears it with Backspace', async () => {
            const user = userEvent.setup();
            const onValueChange = vi.fn();
            const { container } = render(
                <React.StrictMode>
                    <LoopGuard>
                        <InputDate
                            label="Birthday"
                            defaultValue={new Date(1990, 5, 15)}
                            onValueChange={onValueChange}
                        />
                    </LoopGuard>
                </React.StrictMode>,
            );
            const input = getInput(container);
            expect(input.value).toBe('06/15/1990');
            expect(onValueChange).not.toHaveBeenCalled();

            typeInto(input, '03/14/2021');
            expect(onValueChange).toHaveBeenCalledTimes(1);
            expect(sameDay(onValueChange.mock.calls[0]?.[0], 2021, 2, 14)).toBe(true);

            await user.tripleClick(input);
            await user.keyboard('{Backspace}');
            expect(input.value).toBe('');
            expect(onValueChange).toHaveBeenCalledTimes(2);
            expect(onValueChange).toHaveBeenLastCalledWith(undefined);
        });
    });

    describe('form integration with an initial date', () => {
        it('mounts under StrictMode, keeps the date, and submits undefined after a Backspace clear', async () => {
            const user = userEvent.setup();
            const consoleError = vi.spyOn(console, 'error');
            const onSubmit = vi.fn();
            const schema = z.object({ birthdate: z.date().optional() });

            const { container } = render(
                <React.StrictMode>
                    <LoopGuard>
                        <Form
                            schema={schema}
                            defaultValues={{ birthdate: new Date(1990, 5, 15) }}
                            onSubmit={onSubmit}
                        >
                            <InputDate name="birthdate" label="Birthday" />
                            <Button type="submit">Submit</Button>
                        </Form>
                    </LoopGuard>
                </React.StrictMode>,
            );
            const input = getInput(container);
            expect(input.value).toBe('06/15/1990');

            await user.click(screen.getByText('Submit'));
            await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
            expect(sameDay(onSubmit.mock.calls[0]?.[0]?.birthdate, 1990, 5, 15)).toBe(true);

            typeInto(input, '12/25/2000');
            await user.click(screen.getByText('Submit'));
            await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
            expect(sameDay(onSubmit.mock.calls[1]?.[0]?.birthdate, 2000, 11, 25)).toBe(true);

            // The clear reaches the form. (What the field shows afterwards is react-hook-form's
            // call: a Controller whose value is undefined reads back its default value.)
            await user.tripleClick(input);
            await user.keyboard('{Backspace}');
            await user.click(screen.getByText('Submit'));
            await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(3));
            expect(onSubmit.mock.calls[2]?.[0]?.birthdate).toBeUndefined();

            const loopErrors = consoleError.mock.calls.filter((args: unknown[]) =>
                args.some((a) => String(a).includes('Maximum update depth')),
            );
            expect(loopErrors).toHaveLength(0);
            consoleError.mockRestore();
        });
    });

    describe('fast typing', () => {
        // In a browser React renders the state a keystroke sets in a later task, so the next
        // keystroke (under ~30 ms with Playwright's type() or a fast typist) can reach the mask
        // first. testing-library wraps every event in act(), which renders and runs effects before
        // the next event and hides that. These tests switch act off while typing so React schedules
        // work the way a browser does.
        const typeWithoutAct = async (run: () => Promise<void>) => {
            const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
            const { eventWrapper, asyncWrapper } = getConfig();
            // testing-library's asyncWrapper also ends on a setTimeout(0), which a fake clock
            // never fires.
            configure({ eventWrapper: (cb) => cb(), asyncWrapper: (cb) => cb() });
            g.IS_REACT_ACT_ENVIRONMENT = false;
            try {
                await run();
            } finally {
                g.IS_REACT_ACT_ENVIRONMENT = true;
                configure({ eventWrapper, asyncWrapper });
            }
        };
        // Let React and an asynchronous parent finish.
        const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 50)));

        type Save = 'sync' | 'timeout' | 'transition';

        // A parent whose `value` lags the emitted date, the way a server action and a refresh do.
        function SavingParent({
            initial,
            save,
            onChange,
        }: {
            initial?: Date;
            save: Save;
            onChange: (d: Date | undefined) => void;
        }) {
            const [value, setValue] = React.useState<Date | undefined>(initial);
            const [, startTransition] = React.useTransition();
            const store = (d: Date | undefined) => {
                onChange(d);
                if (save === 'sync') setValue(d);
                if (save === 'timeout') setTimeout(() => setValue(d), 5);
                if (save === 'transition') {
                    startTransition(async () => {
                        await new Promise((r) => setTimeout(r, 5));
                        startTransition(() => setValue(d));
                    });
                }
            };
            return (
                <>
                    <InputDate label="Follow up" value={value} onChange={store} />
                    <output data-testid="parent-value">{value?.toDateString() ?? 'none'}</output>
                </>
            );
        }

        let consoleError: ReturnType<typeof vi.spyOn>;
        let commits = 0;
        beforeEach(() => {
            consoleError = vi.spyOn(console, 'error');
            commits = 0;
        });
        afterEach(() => {
            consoleError.mockRestore();
            vi.useRealTimers();
        });

        const renderCounted = (ui: React.ReactElement, strict: boolean) => {
            const counted = (
                <React.Profiler
                    id="count"
                    onRender={() => {
                        commits += 1;
                        // Stop a loop: without act() React keeps running it in the background.
                        if (commits > 200) throw new Error('Render loop: more than 200 commits');
                    }}
                >
                    {ui}
                </React.Profiler>
            );
            return render(strict ? <React.StrictMode>{counted}</React.StrictMode> : counted);
        };

        const expectNoLoop = () => {
            const loopErrors = consoleError.mock.calls.filter((args: unknown[]) =>
                args.some((a) => String(a).includes('Maximum update depth')),
            );
            expect(loopErrors).toHaveLength(0);
            // A settled run commits about twice per keystroke; a loop commits hundreds of times.
            expect(commits).toBeLessThan(60);
        };

        describe.each([false, true])('StrictMode: %s', (strict) => {
            it.each<Save>(['sync', 'timeout', 'transition'])(
                'saves a date typed fast into an empty field (parent saves %s)',
                async (save) => {
                    const onChange = vi.fn();
                    const { container } = renderCounted(
                        <SavingParent save={save} onChange={onChange} />,
                        strict,
                    );
                    const input = getInput(container);
                    const user = userEvent.setup({ delay: null });
                    await user.click(input);
                    await typeWithoutAct(() => user.type(input, '12052024'));
                    await settle();

                    expectNoLoop();
                    expect(input.value).toBe('12/05/2024');
                    expect(onChange).toHaveBeenCalledTimes(1);
                    expect(sameDay(onChange.mock.calls[0]?.[0], 2024, 11, 5)).toBe(true);
                    expect(screen.getByTestId('parent-value')).toHaveTextContent('Thu Dec 05 2024');
                },
            );

            it.each<Save>(['sync', 'timeout', 'transition'])(
                'saves a date typed fast over an existing date (parent saves %s)',
                async (save) => {
                    const onChange = vi.fn();
                    const { container } = renderCounted(
                        <SavingParent initial={new Date(1990, 5, 15)} save={save} onChange={onChange} />,
                        strict,
                    );
                    const input = getInput(container);
                    expect(input.value).toBe('06/15/1990');
                    const user = userEvent.setup({ delay: null });
                    await user.tripleClick(input);
                    await typeWithoutAct(() => user.type(input, '12052024', { skipClick: true }));
                    await settle();

                    expectNoLoop();
                    expect(input.value).toBe('12/05/2024');
                    expect(onChange).toHaveBeenCalledTimes(1);
                    expect(sameDay(onChange.mock.calls[0]?.[0], 2024, 11, 5)).toBe(true);
                    expect(screen.getByTestId('parent-value')).toHaveTextContent('Thu Dec 05 2024');
                },
            );
        });

        it('saves a date typed 10 ms per keystroke (fake timers, parent saves after a timeout)', async () => {
            const onChange = vi.fn();
            const { container } = renderCounted(<SavingParent save="timeout" onChange={onChange} />, true);
            const input = getInput(container);
            await userEvent.setup({ delay: null }).click(input);
            // Fake the clock for the keystroke delays and the parent's save only.
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            const user = userEvent.setup({ delay: 10, advanceTimers: vi.advanceTimersByTime });
            await typeWithoutAct(() => user.type(input, '12052024', { skipClick: true }));
            await act(() => vi.advanceTimersByTimeAsync(100));

            expectNoLoop();
            expect(input.value).toBe('12/05/2024');
            expect(onChange).toHaveBeenCalledTimes(1);
            expect(sameDay(onChange.mock.calls[0]?.[0], 2024, 11, 5)).toBe(true);
            expect(screen.getByTestId('parent-value')).toHaveTextContent('Thu Dec 05 2024');
        });

        it('keeps a partial date typed fast and reports nothing', async () => {
            const onChange = vi.fn();
            const { container } = renderCounted(<SavingParent save="timeout" onChange={onChange} />, true);
            const input = getInput(container);
            const user = userEvent.setup({ delay: null });
            await user.click(input);
            await typeWithoutAct(() => user.type(input, '120520'));
            await settle();

            expectNoLoop();
            expect(input.value).toBe('12/05/20');
            expect(onChange).not.toHaveBeenCalled();
        });

        it('saves a date typed fast into an uncontrolled field', async () => {
            const onValueChange = vi.fn();
            const { container } = renderCounted(<InputDate label="Birthday" onValueChange={onValueChange} />, true);
            const input = getInput(container);
            const user = userEvent.setup({ delay: null });
            await user.click(input);
            await typeWithoutAct(() => user.type(input, '12052024'));
            await settle();

            expectNoLoop();
            expect(input.value).toBe('12/05/2024');
            expect(onValueChange).toHaveBeenCalledTimes(1);
            expect(sameDay(onValueChange.mock.calls[0]?.[0], 2024, 11, 5)).toBe(true);
        });
    });
});
