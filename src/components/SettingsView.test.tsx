import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getRetrievalSettings: vi.fn(), saveRetrievalSettings: vi.fn() }));
vi.mock('../api/settingsApi', () => api);

import { SettingsView } from './SettingsView';

const saved = { lookbackDays: 90, maxReports: 100, maxRequests: 10_000, candidateCountry: '', scanReports: true, listItems: false };

beforeEach(() => {
  api.getRetrievalSettings.mockReset();
  api.saveRetrievalSettings.mockReset();
  api.getRetrievalSettings.mockResolvedValue(saved);
  api.saveRetrievalSettings.mockImplementation(async (value: typeof saved) => value);
});
afterEach(cleanup);

describe('SettingsView', () => {
  it('loads the saved retrieval settings into the form', async () => {
    render(<SettingsView />);
    expect(await screen.findByLabelText('Report lookback (days)')).toHaveValue(90);
    expect(screen.getByLabelText('Maximum reports')).toHaveValue(100);
    expect(screen.getByLabelText('API request budget')).toHaveValue(10000);
    expect(screen.getByRole('checkbox', { name: /Search approved reports/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Include list items/ })).not.toBeChecked();
  });

  it('saves the edited values and confirms', async () => {
    const user = userEvent.setup();
    render(<SettingsView />);
    const lookback = await screen.findByLabelText('Report lookback (days)');
    // A controlled number input receives the whole new value in one change; typing
    // character by character would build "9030" from the existing "90".
    fireEvent.change(lookback, { target: { value: '30' } });
    expect(lookback).toHaveValue(30);
    await user.click(screen.getByRole('checkbox', { name: /Include list items/ }));
    await user.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(api.saveRetrievalSettings).toHaveBeenCalledWith(expect.objectContaining({ lookbackDays: 30, listItems: true }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
  });

  it('resets the form to the defaults without saving them', async () => {
    const user = userEvent.setup();
    api.getRetrievalSettings.mockResolvedValue({ ...saved, lookbackDays: 7, listItems: true });
    // The server owns the defaults, so a reset asks it rather than keeping a copy.
    api.saveRetrievalSettings.mockResolvedValue({ ...saved });
    render(<SettingsView />);
    expect(await screen.findByLabelText('Report lookback (days)')).toHaveValue(7);
    await user.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(await screen.findByLabelText('Report lookback (days)')).toHaveValue(90);
    expect(screen.getByRole('checkbox', { name: /Include list items/ })).not.toBeChecked();
    // An empty payload is what the server normalises to its defaults.
    expect(api.saveRetrievalSettings).toHaveBeenCalledWith({});
  });

  it('reports a save failure and keeps the edited values', async () => {
    const user = userEvent.setup();
    api.saveRetrievalSettings.mockRejectedValue(new Error('Could not save settings'));
    render(<SettingsView />);
    const lookback = await screen.findByLabelText('Report lookback (days)');
    fireEvent.change(lookback, { target: { value: '45' } });
    await user.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save settings');
    // The edit survives the failure rather than being thrown away.
    expect(screen.getByLabelText('Report lookback (days)')).toHaveValue(45);
  });
});
