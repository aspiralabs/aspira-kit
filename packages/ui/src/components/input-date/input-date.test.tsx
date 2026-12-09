/// <reference types="@testing-library/jest-dom" />
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
});
