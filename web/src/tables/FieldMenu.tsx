import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FieldDef, TableDef } from '@shortline/shared';
import { api, ApiFailure, formErrors } from '../api/client';
import { FormAlert, TextField } from '../ui';
import { ChoicesField, linesOf } from './ChoicesField';
import { ConfirmDialog, deleteQuestion, Modal } from './Dialogs';
import { recordsKey, tableKey, tablesKey } from './useRecords';
import { isCalculated, recordNameField } from './values';

type View = 'closed' | 'options' | 'rename' | 'choices' | 'delete';

/**
 * The small menu on a grid header: rename the field, edit a choice list, make it required, name the table's records by
 * it, or delete it. It opens as a dialog so a narrow screen can't clip it. `table` is the field's table; the app's
 * tables list is refreshed too, since record pages build their linked lists from it.
 */
export function FieldMenu({ field, table }: { field: FieldDef; table: TableDef }) {
  const queryClient = useQueryClient();
  const appId = table.appId;
  const namesRecords = recordNameField(table)?.id === field.id;
  const canNameRecords = field.type !== 'link' && !isCalculated(field);
  const [view, setView] = useState<View>('closed');
  const [name, setName] = useState(field.name);
  const [nameError, setNameError] = useState<string | undefined>();
  const [choices, setChoices] = useState('');
  const [choicesError, setChoicesError] = useState<string | undefined>();
  const [general, setGeneral] = useState<string | null>(null);

  const close = () => {
    setView('closed');
    setGeneral(null);
    setNameError(undefined);
    setChoicesError(undefined);
  };

  const patch = useMutation({
    mutationFn: (body: { name?: string; required?: boolean; options?: string[] }) => api<FieldDef>('PATCH', `/api/fields/${field.id}`, body),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tableKey(field.tableId) }),
        queryClient.invalidateQueries({ queryKey: tablesKey(appId) }),
      ]);
      close();
    },
    onError: (err) => {
      const { fields, general: rest } = formErrors(err, ['name', 'options']);
      const taken = !fields.name && err instanceof ApiFailure && err.code === 'conflict' ? err.message : fields.name;
      setNameError(taken);
      setChoicesError(fields.options);
      setGeneral(taken ? null : rest);
    },
  });

  // A record's name shows through links in other tables too, so every record list is refreshed.
  const nameRecords = useMutation({
    mutationFn: () => api<TableDef>('PATCH', `/api/tables/${table.id}`, { labelFieldId: field.id }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tableKey(table.id) }),
        queryClient.invalidateQueries({ queryKey: tablesKey(appId) }),
        queryClient.invalidateQueries({ queryKey: ['records'] }),
      ]);
      close();
    },
    onError: (err) => setGeneral(formErrors(err, []).general),
  });

  const remove = useMutation({
    mutationFn: () => api<void>('DELETE', `/api/fields/${field.id}`),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tableKey(field.tableId) }),
        queryClient.invalidateQueries({ queryKey: recordsKey(field.tableId) }),
        queryClient.invalidateQueries({ queryKey: tablesKey(appId) }),
      ]);
      close();
    },
    onError: (err) => setGeneral(err instanceof ApiFailure ? err.message : 'Something went wrong. Try again.'),
  });

  function open() {
    setName(field.name);
    setGeneral(null);
    setNameError(undefined);
    setView('options');
  }

  function editChoices() {
    setChoices((field.options ?? []).join('\n'));
    setChoicesError(undefined);
    setGeneral(null);
    setView('choices');
  }

  function saveChoices(e: FormEvent) {
    e.preventDefault();
    setChoicesError(undefined);
    setGeneral(null);
    patch.mutate({ options: linesOf(choices) });
  }

  function rename(e: FormEvent) {
    e.preventDefault();
    setNameError(undefined);
    setGeneral(null);
    patch.mutate({ name });
  }

  return (
    <>
      <button type="button" className="icon-button" aria-label={`Field options for ${field.name}`} aria-haspopup="dialog" onClick={open}>
        <span aria-hidden="true">&#8943;</span>
      </button>

      {view === 'options' ? (
        <Modal title={`Field options for ${field.name}`} onClose={close}>
          <div className="menu-list">
            <button type="button" onClick={() => setView('rename')}>Rename</button>
            {field.type === 'choice' ? <button type="button" onClick={editChoices}>Edit choices</button> : null}
            {field.type !== 'checkbox' && field.type !== 'lookup' && field.type !== 'rollup' ? (
              <button type="button" aria-pressed={field.required} disabled={patch.isPending} onClick={() => patch.mutate({ required: !field.required })}>
                Required
              </button>
            ) : null}
            {canNameRecords && namesRecords ? <p className="menu-note">Records are named by this field</p> : null}
            {canNameRecords && !namesRecords ? (
              <button type="button" disabled={nameRecords.isPending} onClick={() => { setGeneral(null); nameRecords.mutate(); }}>Use as record name</button>
            ) : null}
            <button type="button" className="danger" onClick={() => { setGeneral(null); setView('delete'); }}>Delete field</button>
          </div>
          <FormAlert message={general} />
          <div className="actions"><button type="button" onClick={close}>Close</button></div>
        </Modal>
      ) : null}

      {view === 'rename' ? (
        <Modal title="Rename field" onClose={close}>
          <form onSubmit={rename} noValidate>
            <TextField label="Field name" value={name} onChange={(e) => setName(e.target.value)} error={nameError} autoFocus />
            <FormAlert message={general} />
            <div className="actions">
              <button type="submit" className="primary" disabled={patch.isPending || name.trim() === ''}>Save</button>
              <button type="button" onClick={close}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {view === 'choices' ? (
        <Modal title={`Edit choices for ${field.name}`} onClose={close}>
          <form onSubmit={saveChoices} noValidate>
            <ChoicesField value={choices} onChange={setChoices} error={choicesError} autoFocus />
            <FormAlert message={general} />
            <div className="actions">
              <button type="submit" className="primary" disabled={patch.isPending || linesOf(choices).length === 0}>Save</button>
              <button type="button" onClick={close}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {view === 'delete' ? (
        <ConfirmDialog question={deleteQuestion(field.name)} busy={remove.isPending} error={general} onConfirm={() => remove.mutate()} onCancel={close} />
      ) : null}
    </>
  );
}
