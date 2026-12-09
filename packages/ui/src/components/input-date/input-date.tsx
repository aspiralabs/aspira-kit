'use client';

import * as React from 'react';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat.js';
import type { FactoryOpts } from 'imask';

import { cn } from '../../lib/cn.js';
import { Input } from '../input/index.js';
import { Icon } from '../icon/index.js';
import { Calendar } from '../calendar/index.js';
import { FormError } from '../form/index.js';
import {
    PopoverPrimitive,
    PopoverTriggerPrimitive,
    PopoverContentPrimitive,
} from '../../primitives/popover-primitive.js';

dayjs.extend(customParseFormat);

const DEFAULT_FORMAT = 'MM/DD/YYYY';
const DATE_MASK: FactoryOpts = { mask: '00/00/0000' };

interface InputDateProps {
    name?: string;
    label?: string;
    placeholder?: string;
    /** Canonical value — a JS `Date` or undefined. */
    value?: Date;
    defaultValue?: Date;
    onValueChange?: (value: Date | undefined) => void;
    /** Form / react-hook-form compatibility — `<Form>` spreads `{ onChange, value }`. */
    onChange?: (value: Date | undefined) => void;
    disabled?: boolean;
    error?: FormError;
    /** Oldest allowed date (inclusive). Defaults to 1900-01-01. */
    fromDate?: Date;
    /** Newest allowed date (inclusive). Defaults to 2100-12-31. */
    toDate?: Date;
    /** dayjs format string for the input display and parsing. Default: `MM/DD/YYYY`. */
    format?: string;
    size?: 'default' | 'sm' | 'xs';
    className?: string;
}

function toDisplayString(date: Date | undefined, format: string): string {
    if (!date) return '';
    const d = dayjs(date);
    return d.isValid() ? d.format(format) : '';
}

function parseDisplayString(str: string, format: string): Date | undefined {
    if (!str) return undefined;
    const d = dayjs(str, format, true);
    return d.isValid() ? d.toDate() : undefined;
}

function isWithinBounds(date: Date, fromDate: Date, toDate: Date): boolean {
    const t = date.getTime();
    return t >= fromDate.getTime() && t <= toDate.getTime();
}

function InputDate({
    name,
    label,
    placeholder,
    value,
    defaultValue,
    onValueChange,
    onChange,
    disabled,
    error,
    fromDate = new Date(1900, 0, 1),
    toDate = new Date(2100, 11, 31),
    format = DEFAULT_FORMAT,
    size = 'default',
    className,
}: InputDateProps) {
    // Controlled when parent binds `value` directly, or when Form/RHF wires `onChange` through.
    const controlledByParent = value !== undefined || onChange !== undefined;

    const [internalDate, setInternalDate] = React.useState<Date | undefined>(defaultValue);
    const currentDate: Date | undefined = controlledByParent ? value : internalDate;
    const canonical = toDisplayString(currentDate, format);

    // `committedText` is the text of the date the field holds: one the user typed or picked, or one
    // the parent set. It is the Input's `value`, so the Input writes it into the mask only when it
    // changes; partial text the user is still typing never goes through React state. The Input
    // recognizes a committed date the user just typed and leaves the mask alone.
    const [committedText, setCommittedText] = React.useState<string>(canonical);
    // The text of the date last reported to the parent or taken from it. Used to report each change
    // once.
    const lastEmittedRef = React.useRef<string>(canonical);
    // Dates reported to the parent that its `value` has not caught up to yet, oldest first. A parent
    // that saves asynchronously (a server action, then a refresh) passes earlier dates back a few
    // renders late; those are not changes and must not overwrite what the user has typed since.
    const pendingRef = React.useRef<string[]>([]);
    const lastCanonicalRef = React.useRef<string>(canonical);

    // Follow the parent's (or internal) date. Compared as display text, so a new Date object for
    // the same day is not a change.
    React.useEffect(() => {
        if (canonical === lastCanonicalRef.current) return;
        lastCanonicalRef.current = canonical;
        const pendingIndex = pendingRef.current.indexOf(canonical);
        if (pendingIndex !== -1) {
            // The parent caught up to a date we reported.
            pendingRef.current.splice(0, pendingIndex + 1);
            return;
        }
        // A date the parent set itself.
        pendingRef.current = [];
        lastEmittedRef.current = canonical;
        setCommittedText(canonical);
    }, [canonical]);

    // Out-of-range check for typed dates. Paints the input error (the caller's `error`
    // takes precedence, since Form wires it via RHF).
    const [rangeError, setRangeError] = React.useState<FormError | undefined>(undefined);

    const [open, setOpen] = React.useState(false);
    const [viewMonth, setViewMonth] = React.useState<Date>(
        () => currentDate ?? new Date(),
    );

    const fireChange = (next: Date | undefined) => {
        const nextText = toDisplayString(next, format);
        lastEmittedRef.current = nextText;
        pendingRef.current.push(nextText);
        setCommittedText(nextText);
        if (!controlledByParent) setInternalDate(next);
        onValueChange?.(next);
        onChange?.(next);
    };

    const handleInputChange = ({ value: nextString }: { value: string; typedValue: unknown }) => {
        // Called for each edit of the mask by the user (the Input does not report its own writes
        // of `committedText`). Report a change only for a complete, valid date or an empty field,
        // and only when it differs from the last date reported or taken from the parent.
        const trimmed = nextString?.trim() ?? '';

        if (!trimmed) {
            setRangeError(undefined);
            if (lastEmittedRef.current !== '') fireChange(undefined);
            return;
        }

        // Only emit once the string parses to a full valid date in the expected format.
        const parsed = parseDisplayString(trimmed, format);
        if (!parsed) {
            // Still typing / invalid — don't emit yet, and don't set a range error.
            setRangeError(undefined);
            return;
        }

        if (!isWithinBounds(parsed, fromDate, toDate)) {
            setRangeError({
                type: 'range',
                message: `Date must be between ${dayjs(fromDate).format(format)} and ${dayjs(toDate).format(format)}`,
                ref: null as unknown as FormError['ref'],
            });
            return;
        }

        setRangeError(undefined);
        if (lastEmittedRef.current !== toDisplayString(parsed, format)) fireChange(parsed);
    };

    const handleCalendarSelect = (date: Date | undefined) => {
        if (!date) {
            setRangeError(undefined);
            fireChange(undefined);
            setOpen(false);
            return;
        }
        setRangeError(undefined);
        setViewMonth(date);
        fireChange(date);
        setOpen(false);
    };

    const handleOpenChange = (next: boolean) => {
        if (next && currentDate) {
            // When opening, jump the calendar to the currently-selected month.
            setViewMonth(currentDate);
        }
        setOpen(next);
    };

    const effectiveError: FormError | undefined = error ?? rangeError;

    return (
        <div className={cn('relative w-full', className)} data-slot="input-date">
            <Input
                name={name}
                label={label}
                placeholder={placeholder ?? format}
                // Controlled by the committed date only. Feeding the mask's own text back in lags a
                // keystroke behind when the user types fast, writes old text over new and loops.
                value={committedText}
                mask={DATE_MASK}
                onValueChange={handleInputChange}
                disabled={disabled}
                error={effectiveError}
                size={size}
                // Reserve space for the calendar icon button inside the input's padding.
                className="pr-11"
            />

            <PopoverPrimitive open={open} onOpenChange={handleOpenChange}>
                <PopoverTriggerPrimitive asChild>
                    <button
                        type="button"
                        disabled={disabled}
                        aria-label="Open calendar"
                        data-slot="input-date-trigger"
                        className={cn(
                            'absolute right-1.5 size-8 rounded-md flex items-center justify-center text-foreground-subtext cursor-pointer hover:bg-background hover:text-foreground transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                            // Align the button vertically against the input's label-aware layout.
                            label ? 'top-[calc(50%+0.75rem)] -translate-y-1/2' : 'top-1/2 -translate-y-1/2',
                        )}
                    >
                        <Icon icon="calendar_today" size={18} />
                    </button>
                </PopoverTriggerPrimitive>
                <PopoverContentPrimitive
                    align="end"
                    sideOffset={6}
                    // Override the popover's default `w-72 p-4` for the calendar layout.
                    className="w-auto p-0"
                >
                    <Calendar
                        mode="single"
                        selected={currentDate}
                        month={viewMonth}
                        onMonthChange={setViewMonth}
                        onSelect={handleCalendarSelect}
                        disabled={[{ before: fromDate }, { after: toDate }]}
                        captionLayout="dropdown"
                        startMonth={fromDate}
                        endMonth={toDate}
                    />
                </PopoverContentPrimitive>
            </PopoverPrimitive>
        </div>
    );
}

InputDate.displayName = 'InputDate';

export { InputDate };
export type { InputDateProps };
