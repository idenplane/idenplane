import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button } from '../Button';
import { Icons } from '../icons';

describe('Button', () => {
  it('keeps the label and icons in the layout and disables clicks while loading', async () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <Button icon={Icons.Plus} loading loadingLabel="Creating" onClick={onClick}>Create</Button>,
    );
    const button = screen.getByRole('button', { name: 'Creating' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Create')).toHaveClass('opacity-0');
    expect(button.querySelector('svg')).toBeInTheDocument();
    expect(button.querySelector('[class*="motion-safe:animate-spin"]')).toBeInTheDocument();
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    rerender(<Button disabled loading={false}>Create</Button>);
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute('aria-busy');
  });

  it('renders its children', () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('defaults to type="button"', () => {
    render(<Button>Go</Button>);
    expect(screen.getByRole('button')).toHaveAttribute('type', 'button');
  });

  it('calls onClick when pressed', async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();
    render(<Button onClick={onClick}>Click</Button>);
    await user.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('does not fire onClick when disabled', async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();
    render(<Button disabled onClick={onClick}>Nope</Button>);
    await user.click(screen.getByRole('button'));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders leading and trailing icons without polluting the accessible name', () => {
    render(<Button icon={Icons.Plus} iconRight={Icons.ArrowR}>Create</Button>);
    const btn = screen.getByRole('button', { name: 'Create' });
    expect(btn.querySelectorAll('svg')).toHaveLength(2);
    btn.querySelectorAll('svg').forEach((svg) => expect(svg).toHaveAttribute('aria-hidden', 'true'));
  });

  it('applies the full-width class when `full`', () => {
    render(<Button full>Wide</Button>);
    expect(screen.getByRole('button').className).toContain('w-full');
  });
});
