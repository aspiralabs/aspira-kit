/// <reference types="@testing-library/jest-dom" />
import { act, configure, fireEvent, getConfig, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { createRef, useState } from 'react';
import { Input } from './input.js';

// Reproduces the RecipeTimeSelector pattern: a controlled, masked Input whose
// onValueChange feeds parent state that is passed straight back as `value`.
// A fresh inline mask object is created every render on purpose — that is
// exactly what the real call-site does and what used to trigger the loop.
function ControlledMaskedInput({ initial }: { initial: string }) {
    const [value, setValue] = useState(initial);
    return (
        <Input
            label="Hours"
            inputMode="numeric"
            mask={{ mask: Number, scale: 0, min: 0 }}
            value={value}
            onValueChange={({ value }) => setValue(value)}
        />
    );
}

describe('Input (masked, controlled)', () => {
    it('mounts a controlled masked input without an infinite render loop', () => {
        // A render loop surfaces in jsdom as "Maximum update depth exceeded"
        // thrown during render. render() would throw; assert it does not.
        expect(() => render(<ControlledMaskedInput initial="0" />)).not.toThrow();
        const input = screen.getByRole('textbox') as HTMLInputElement;
        expect(input.value).toBe('0');
    });

    it('preserves a non-zero initial value instead of clearing it', () => {
        render(<ControlledMaskedInput initial="30" />);
        const input = screen.getByRole('textbox') as HTMLInputElement;
        expect(input.value).toBe('30');
    });

    it('still reports genuine user edits through onValueChange', () => {
        const onValueChange = vi.fn();
        render(
            <Input
                label="Minutes"
                inputMode="numeric"
                mask={{ mask: Number, scale: 0, min: 0, max: 59 }}
                value="0"
                onValueChange={onValueChange}
            />,
        );
        const input = screen.getByRole('textbox') as HTMLInputElement;
        onValueChange.mockClear();
        fireEvent.input(input, { target: { value: '45' } });
        expect(onValueChange).toHaveBeenCalledWith(expect.objectContaining({ value: '45' }));
    });
});

describe('Input (sync echo guard)', () => {
    it('reports a clear back to empty through onValueChange', () => {
        // The guard swallows the mask's empty emission on mount. It must be
        // one-shot: clearing the field later is a real edit and must be reported.
        const onValueChange = vi.fn();
        render(<Input label="Name" defaultValue="Jane" onValueChange={onValueChange} />);
        const input = screen.getByRole('textbox') as HTMLInputElement;
        onValueChange.mockClear();
        fireEvent.input(input, { target: { value: '' } });
        expect(onValueChange).toHaveBeenLastCalledWith(expect.objectContaining({ value: '' }));
    });

    it('does not echo a programmatic value change back through onValueChange', () => {
        function Parent() {
            const [value, setValue] = useState('a');
            return (
                <>
                    <Input label="Name" value={value} onValueChange={onValueChange} />
                    <button type="button" onClick={() => setValue('programmatic')}>
                        set
                    </button>
                </>
            );
        }
        const onValueChange = vi.fn();
        render(<Parent />);
        onValueChange.mockClear();
        fireEvent.click(screen.getByText('set'));
        expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('programmatic');
        expect(onValueChange).not.toHaveBeenCalled();
    });
});

describe('Input (fast typing, controlled)', () => {
    it('keeps every keystroke when the value comes back after the next keystroke', async () => {
        // In a browser the parent's re-render with the reported value can land after the next
        // keystroke. testing-library's act() hides that, so type with act off.
        const consoleError = vi.spyOn(console, 'error');
        const onValueChange = vi.fn();
        function Parent() {
            const [value, setValue] = useState('');
            return (
                <Input
                    label="Date"
                    mask={{ mask: '00/00/0000' }}
                    value={value}
                    onValueChange={(v) => {
                        onValueChange(v);
                        setValue(v.value);
                    }}
                />
            );
        }
        let commits = 0;
        render(
            <React.Profiler
                id="count"
                onRender={() => {
                    commits += 1;
                    if (commits > 200) throw new Error('Render loop: more than 200 commits');
                }}
            >
                <Parent />
            </React.Profiler>,
        );
        const input = screen.getByRole('textbox') as HTMLInputElement;
        const user = userEvent.setup({ delay: null });
        await user.click(input);
        const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
        const { eventWrapper, asyncWrapper } = getConfig();
        configure({ eventWrapper: (cb) => cb(), asyncWrapper: (cb) => cb() });
        g.IS_REACT_ACT_ENVIRONMENT = false;
        try {
            await user.type(input, '12052024', { skipClick: true });
        } finally {
            g.IS_REACT_ACT_ENVIRONMENT = true;
            configure({ eventWrapper, asyncWrapper });
        }
        await act(() => new Promise<void>((r) => setTimeout(r, 50)));

        expect(input.value).toBe('12/05/2024');
        expect(onValueChange).toHaveBeenLastCalledWith(expect.objectContaining({ value: '12/05/2024' }));
        expect(commits).toBeLessThan(60);
        const loopErrors = consoleError.mock.calls.filter((args: unknown[]) =>
            args.some((a) => String(a).includes('Maximum update depth')),
        );
        expect(loopErrors).toHaveLength(0);
        consoleError.mockRestore();
    });
});

describe('Input (password)', () => {
    it('renders type=password with a show/hide toggle that is out of the tab order', () => {
        const { container } = render(<Input label="Password" type="password" defaultValue="hunter2" />);
        const input = container.querySelector('input') as HTMLInputElement;
        expect(input.type).toBe('password');
        const toggle = screen.getByRole('button', { name: 'Show password' });
        expect(toggle).toHaveAttribute('tabindex', '-1');
    });

    it('reveals and re-hides the value on toggle', () => {
        const { container } = render(<Input label="Password" type="password" defaultValue="hunter2" />);
        const input = container.querySelector('input') as HTMLInputElement;
        fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
        expect(input.type).toBe('text');
        fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
        expect(input.type).toBe('password');
    });

    it('renders no toggle for other types and follows disabled', () => {
        const { rerender } = render(<Input label="Email" type="email" />);
        expect(screen.queryByRole('button', { name: /password/ })).toBeNull();
        rerender(<Input label="Password" type="password" disabled />);
        expect(screen.getByRole('button', { name: 'Show password' })).toBeDisabled();
    });
});

describe('Input (forwarded ref)', () => {
    it('gives an object ref the underlying input element', () => {
        const ref = createRef<HTMLInputElement>();
        render(<Input aria-label="Name" ref={ref} />);
        expect(ref.current).toBe(screen.getByRole('textbox'));
    });

    it('calls a callback ref with the element and keeps the mask working', () => {
        const refCallback = vi.fn();
        const onValueChange = vi.fn();
        render(
            <Input
                aria-label="Minutes"
                ref={refCallback}
                mask={{ mask: Number, scale: 0, min: 0, max: 59 }}
                onValueChange={onValueChange}
            />,
        );
        const input = screen.getByRole('textbox') as HTMLInputElement;
        expect(refCallback).toHaveBeenCalledWith(input);
        fireEvent.input(input, { target: { value: '45' } });
        expect(onValueChange).toHaveBeenCalledWith(expect.objectContaining({ value: '45' }));
    });

    it('lets the caller drive focus and selection through the ref', () => {
        const ref = createRef<HTMLInputElement>();
        render(<Input aria-label="Title" ref={ref} defaultValue="Chop onions" />);
        ref.current?.focus();
        ref.current?.setSelectionRange(0, 4);
        expect(document.activeElement).toBe(ref.current);
        expect(ref.current?.selectionStart).toBe(0);
        expect(ref.current?.selectionEnd).toBe(4);
    });
});

describe('Input (hidden)', () => {
    it('renders a bare hidden input that posts its name and value', () => {
        const { container } = render(
            <form data-testid="form">
                <Input type="hidden" name="redirectTo" value="/recipes" label="ignored" />
            </form>,
        );
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(screen.queryByText('ignored')).toBeNull();
        const hidden = container.querySelector('input[type="hidden"]') as HTMLInputElement;
        expect(hidden).not.toBeNull();
        expect(hidden.name).toBe('redirectTo');
        expect(hidden.value).toBe('/recipes');
        expect(new FormData(screen.getByTestId('form') as HTMLFormElement).get('redirectTo')).toBe('/recipes');
        expect(hidden.parentElement?.tagName).toBe('FORM');
    });

    it('forwards a ref to the hidden input', () => {
        const ref = createRef<HTMLInputElement>();
        render(<Input type="hidden" name="token" defaultValue="abc" ref={ref} />);
        expect(ref.current?.type).toBe('hidden');
        expect(ref.current?.value).toBe('abc');
    });
});
