/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getRequestDependencies, maxHttpDependencies, type AzInvokeHttpRequest } from '../../../azureInvoke/models/azInvokeHttpSchema';
import { type DependencyLabels, type InvocationSource } from '../shared/invocationEditorProtocol';
import { RequestPicker } from './RequestPicker';

/** Live controls for one value taken from a group's request. */
interface ValueRow {
    name: HTMLInputElement;
    pointer: HTMLInputElement;
}

/** A request that runs first, with the values this request reads from it. */
interface RequestGroup {
    /** Saved invocation ID, not its display name. */
    id: string;
    element: HTMLElement;
    title: HTMLElement;
    values: HTMLElement;
    addVariable: HTMLButtonElement;
    rows: ValueRow[];
}

/**
 * Edits the requests that run first and the values read from them, without resolving any value.
 * `dependsOn` saves the list in display order, which is the run order. `bindings` saves each value's variable and selector.
 * Until the user edits this tab, both are saved and sent exactly as they were loaded.
 */
export class ResponseBindingsEditor {
    public readonly element = document.createElement('section');
    private readonly list = document.createElement('div');
    private readonly groups: RequestGroup[] = [];
    private readonly picker: RequestPicker;
    private sources: InvocationSource[];
    /** Group being dragged by its grip, if any. */
    private dragged: RequestGroup | undefined;
    /** Saved definitions this tab was filled from. Cleared by the first edit. */
    private loaded: Pick<AzInvokeHttpRequest, 'bindings' | 'dependsOn'> | undefined;

    public constructor(
        request: AzInvokeHttpRequest,
        sources: InvocationSource[],
        private readonly labels: DependencyLabels,
        private readonly notifyChange: () => void,
    ) {
        this.element.className = 'response-bindings';
        this.sources = sources;
        this.picker = new RequestPicker(sources, labels, id => {
            this.appendGroup(id).addVariable.focus();
            this.onChange();
        });
        const hint = document.createElement('p');
        hint.className = 'hint';
        hint.textContent = labels.hint;
        this.list.className = 'dependency-list';
        this.list.addEventListener('dragover', event => this.onDragOver(event));
        this.list.addEventListener('drop', event => event.preventDefault());
        this.element.append(hint, this.list, this.picker.element);
        this.set(request);
    }

    /**
     * Returns the loaded definitions until the first edit, then converts the form controls, leaving empty lists absent.
     */
    public read(): Pick<AzInvokeHttpRequest, 'bindings' | 'dependsOn'> {
        // Don't rebuild unedited definitions. The result of a request sent in another shape counts as out of date.
        if (this.loaded) {
            return this.loaded;
        }
        const bindings = this.groups.flatMap(group => group.rows.map(row => ({ name: row.name.value, sourceId: group.id, pointer: row.pointer.value })));
        const dependsOn = this.groups.map(group => group.id);
        return {
            ...(bindings.length ? { bindings } : {}),
            ...(dependsOn.length ? { dependsOn } : {}),
        };
    }

    public set(request: AzInvokeHttpRequest): void {
        this.groups.length = 0;
        this.list.replaceChildren();
        for (const id of getRequestDependencies(request)) {
            const group = this.appendGroup(id);
            for (const binding of request.bindings ?? []) {
                if (binding.sourceId === id) {
                    this.appendValue(group, binding.name, binding.pointer);
                }
            }
        }
        this.loaded = {
            ...(request.bindings ? { bindings: request.bindings } : {}),
            ...(request.dependsOn ? { dependsOn: request.dependsOn } : {}),
        };
        this.updateLimits();
    }

    public setSources(sources: InvocationSource[]): void {
        this.sources = sources;
        for (const group of this.groups) {
            group.title.textContent = this.getName(group.id);
        }
        this.updateLimits();
    }

    /**
     * Reports an edit. Every edit must go through here, so `read` stops returning the loaded definitions.
     */
    private onChange(): void {
        this.loaded = undefined;
        this.notifyChange();
    }

    private appendGroup(id: string): RequestGroup {
        const element = document.createElement('div');
        element.className = 'dependency-group';
        element.dataset.sourceId = id;
        const header = document.createElement('div');
        header.className = 'dependency-header';
        const grip = document.createElement('button');
        grip.type = 'button';
        grip.className = 'secondary grip';
        grip.textContent = '\u283f';
        grip.title = this.labels.reorder;
        grip.setAttribute('aria-label', this.labels.reorder);
        const title = document.createElement('span');
        title.textContent = this.getName(id);
        const remove = createRemoveButton(this.labels.removeRequest);
        header.append(grip, title, remove);
        const values = document.createElement('div');
        values.className = 'dependency-values';
        const addVariable = document.createElement('button');
        addVariable.type = 'button';
        addVariable.className = 'secondary add-variable';
        addVariable.textContent = `+ ${this.labels.addVariable}`;
        element.append(header, values, addVariable);
        this.list.append(element);

        const group: RequestGroup = { id, element, title, values, addVariable, rows: [] };
        this.groups.push(group);
        addVariable.addEventListener('click', () => {
            this.appendValue(group, '', '').name.focus();
            this.onChange();
        });
        // Only the grip starts a drag, so text in the value fields stays selectable.
        grip.addEventListener('pointerdown', () => element.draggable = true);
        element.addEventListener('dragstart', event => {
            this.dragged = group;
            event.dataTransfer?.setData('text/plain', id);
            element.classList.add('dragging');
        });
        element.addEventListener('dragend', () => {
            element.draggable = false;
            element.classList.remove('dragging');
            this.dragged = undefined;
            this.syncOrder();
        });
        grip.addEventListener('keydown', event => {
            const offset = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
            const sibling = this.groups[this.groups.indexOf(group) + offset];
            if (offset && sibling) {
                event.preventDefault();
                sibling.element.insertAdjacentElement(offset < 0 ? 'beforebegin' : 'afterend', element);
                this.syncOrder();
                grip.focus();
            }
        });
        remove.addEventListener('click', () => {
            this.groups.splice(this.groups.indexOf(group), 1);
            element.remove();
            this.updateLimits();
            this.onChange();
            this.picker.input.focus();
        });
        this.updateLimits();
        return group;
    }

    private appendValue(group: RequestGroup, nameValue: string, pointerValue: string): ValueRow {
        const element = document.createElement('div');
        element.className = 'binding-row';
        const name = document.createElement('input');
        name.value = nameValue;
        name.placeholder = 'accountId';
        name.maxLength = 64;
        const pointer = document.createElement('input');
        pointer.value = pointerValue;
        pointer.placeholder = '/body/id';
        pointer.maxLength = 1000;
        const fields = [[name, this.labels.name, this.labels.nameTooltip], [pointer, this.labels.pointer, this.labels.pointerTooltip]] as const;
        for (const [control, text, tooltip] of fields) {
            const label = document.createElement('label');
            const caption = document.createElement('span');
            caption.textContent = text;
            label.title = tooltip;
            label.append(caption, control);
            element.append(label);
            control.addEventListener('input', () => this.onChange());
        }
        const row: ValueRow = { name, pointer };
        const remove = createRemoveButton(this.labels.removeVariable);
        remove.addEventListener('click', () => {
            // Removing the last value keeps the request in the list, so it still runs first.
            group.rows.splice(group.rows.indexOf(row), 1);
            element.remove();
            this.updateLimits();
            this.onChange();
            group.addVariable.focus();
        });
        element.append(remove);
        group.values.append(element);
        group.rows.push(row);
        this.updateLimits();
        return row;
    }

    /** Moves the dragged group above or below the group under the pointer. */
    private onDragOver(event: DragEvent): void {
        const dragged = this.dragged;
        const target = (event.target as Element | null)?.closest<HTMLElement>('.dependency-group');
        if (!dragged) {
            return;
        }
        event.preventDefault();
        if (target && target !== dragged.element) {
            const bounds = target.getBoundingClientRect();
            target.insertAdjacentElement(event.clientY < bounds.top + bounds.height / 2 ? 'beforebegin' : 'afterend', dragged.element);
        }
    }

    /** Reorders groups to match the page after a move, and reports a change only when the order changed. */
    private syncOrder(): void {
        const order = [...this.list.children];
        const before = this.groups.map(group => group.id).join('\n');
        this.groups.sort((a, b) => order.indexOf(a.element) - order.indexOf(b.element));
        if (this.groups.map(group => group.id).join('\n') !== before) {
            this.onChange();
        }
    }

    /** Keeps saved lists within the schema limits, and offers only requests not already in the list. */
    private updateLimits(): void {
        const selected = new Set(this.groups.map(group => group.id));
        this.picker.setSources(this.sources.filter(source => !selected.has(source.id)));
        this.picker.input.disabled = this.groups.length >= maxHttpDependencies;
        const values = this.groups.reduce((count, group) => count + group.rows.length, 0);
        for (const group of this.groups) {
            group.addVariable.disabled = values >= maxHttpDependencies;
        }
    }

    private getName(id: string): string {
        return this.sources.find(source => source.id === id)?.name ?? this.labels.unavailable;
    }
}

function createRemoveButton(label: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary remove';
    button.textContent = '\u00d7';
    button.title = label;
    button.setAttribute('aria-label', label);
    return button;
}
