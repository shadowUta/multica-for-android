import { expect, test } from '@jest/globals';
import { render } from '@testing-library/react-native';
import { displayTime, MessageMetadata } from '../src/MessageMetadata';

test('the first message on each local day shows its date; subsequent messages keep the full date in their accessible label', () => {
  const today = new Date(2026, 10, 30, 9, 45).toISOString();
  const yesterday = new Date(2026, 10, 29, 22).toISOString();
  const earlier = new Date(2026, 10, 30, 8).toISOString();
  const full = displayTime(today);
  const view = render(<MessageMetadata author="小林" createdAt={today} />);
  expect(view.getByText(full)).toBeTruthy();
  view.rerender(<MessageMetadata author="小林" createdAt={today} previousAt={yesterday} />);
  expect(view.getByText(full)).toBeTruthy();
  view.rerender(<MessageMetadata author="小林" createdAt={today} previousAt={earlier} />);
  expect(view.queryByText(full)).toBeNull();
  expect(view.getByLabelText('小林，' + full)).toBeTruthy();
});
