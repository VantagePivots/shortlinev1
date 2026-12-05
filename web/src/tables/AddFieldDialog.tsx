import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FieldDef, FieldType } from '@shortline/shared';
import { api, ApiFailure, formErrors } from '../api/client';
import { FormAlert, TextField } from '../ui';
import { Modal } from './Dialogs';
import { tableKey } from './useRecords';

const KINDS: { type: FieldType; label: string }[] = [
  { type: 'text', label: 'Text' },
  { type: 'number', label: 'Number' },
  { type: 'date', label: 'Date' },
  { type: 'checkbox', label: 'Checkbox' },
  { type: 'choice', label: 'Choice list' },
];

const linesOf = (text: string) => text.split('\n').map((l) => l.trim()).filter((l) => l !== '');

interface Props {
  tableId: string;
  onClose(): void;
  onAdded?(field: FieldDef): void;
}

export function AddFieldDialog({ tableId, onClose, onAdded }: Props) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [type, setType] = useState<FieldType>('text');
  const [choices, setChoices] = useState('');
  const [required, setRequired] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);

  const options = linesOf(choices);
  const ready = name.trim() !== '' && (type !== 'choice' || options.length > 0);

  const save = useMutation({
    mutationFn: () => api<FieldDef>('POST', `/api/tables/${tableId}/fields`, {
      name,
      type,
      ...(type === 'checkbox' ? {} : { required }),
      ...(type === 'choice' ? { options } : {}),
    }),
    onSuccess: async (field) => {
      await queryClient.invalidateQueries({ queryKey: tableKey(tableId) });
      onAdded?.(field);
      onClose();
    },
    onError: (err) => {
      const { fields, general: rest } = formErrors(err, ['name', 'options']);
      // A taken name comes back as a conflict with no field key; it belongs under the name box.
      if (!fields.name && err instanceof ApiFailure && err.code === 'conflict') {
        setErrors({ ...fields, name: err.message });
        setGeneral(null);
      } else {
        setErrors(fields);
        setGeneral(rest);
      }
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || save.isPending) return;
    setErrors({});
    setGeneral(null);
    save.mutate();
  }

  return (
    <Modal title="Add field" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <TextField label="Field name" value={name} onChange={(e) => setName(e.target.value)} error={errors.name} autoFocus />
        <div className="field">
          <label htmlFor="add-field-kind">Kind</label>
          <select id="add-field-kind" value={type} onChange={(e) => setType(e.target.value as FieldType)}>
            {KINDS.map((k) => <option key={k.type} value={k.type}>{k.label}</option>)}
          </select>
        </div>
        {type === 'choice' ? (
          <div className="field">
            <label htmlFor="add-field-choices">Choices (one per line)</label>
            <textarea
              id="add-field-choices"
              rows={4}
              value={choices}
              onChange={(e) => setChoices(e.target.value)}
              aria-invalid={errors.options ? true : undefined}
              aria-describedby={errors.options ? 'add-field-choices-error' : undefined}
            />
            {errors.options ? <p id="add-field-choices-error" className="field-error">{errors.options}</p> : null}
          </div>
        ) : null}
        {type !== 'checkbox' ? (
          <label className="check">
            <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} />
            Required
          </label>
        ) : null}
        <FormAlert message={general} />
        <div className="actions">
          <button type="submit" className="primary" disabled={!ready || save.isPending}>Save</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}
