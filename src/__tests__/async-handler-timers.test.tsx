import * as React from 'react';
import { Pressable, Text, View } from 'react-native';

import { cleanup, fireEvent, render, screen, waitFor } from '..';
import { flushMicroTasks } from '../flush-micro-tasks';

async function pumpRealTicks(times: number): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await flushMicroTasks();
  }
}

describe('fireEvent awaits the async handler promise', () => {
  test('commits the final state after a deferred async onPress resolves', async () => {
    let resolveLoginGate!: () => void;
    const loginGate = new Promise<void>((resolve) => {
      resolveLoginGate = resolve;
    });

    function LoginButton() {
      const [status, setStatus] = React.useState('idle');

      const onPress = async () => {
        setStatus('loading');
        await loginGate;
        setStatus('logged-in');
      };

      return (
        <Pressable onPress={onPress}>
          <Text>{status}</Text>
        </Pressable>
      );
    }

    await render(<LoginButton />);
    expect(screen.getByText('idle')).toBeOnTheScreen();

    const pressPromise = fireEvent.press(screen.getByText('idle'));
    await pumpRealTicks(3);

    resolveLoginGate();
    await pressPromise;

    expect(screen.getByText('logged-in')).toBeOnTheScreen();
  });

  test('generic fireEvent resolves with the handler return value; fireEvent.press stays void', async () => {
    const asyncHandler = jest.fn(() => Promise.resolve('async-result'));
    const syncHandler = jest.fn(() => 'sync-result');

    await render(
      <View>
        <Pressable testID="async-btn" onPress={asyncHandler}>
          <Text>Async</Text>
        </Pressable>
        <Pressable testID="sync-btn" onPress={syncHandler}>
          <Text>Sync</Text>
        </Pressable>
      </View>,
    );

    await expect(fireEvent(screen.getByTestId('async-btn'), 'press')).resolves.toBe('async-result');
    await expect(fireEvent(screen.getByTestId('sync-btn'), 'press')).resolves.toBe('sync-result');
    await expect(fireEvent.press(screen.getByTestId('async-btn'))).resolves.toBeUndefined();
  });
});

describe('waitFor fake timers cleanup', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test('cleanup aborts a pending fake-timer waitFor with a clear error and stops polling', async () => {
    jest.useFakeTimers();
    const expectation = jest.fn(() => {
      throw new Error('not ready yet');
    });

    const waitForPromise = waitFor(expectation, { timeout: 10_000, interval: 50 });

    // Let the fake loop start and perform at least one clock advance.
    await pumpRealTicks(8);
    expect(expectation).toHaveBeenCalled();
    const callsAtAbort = expectation.mock.calls.length;

    await cleanup();

    await expect(waitForPromise).rejects.toThrow('waitFor was aborted by cleanup');

    // The aborted loop must not run the expectation or advance the clock again.
    await pumpRealTicks(12);
    expect(expectation.mock.calls.length).toBe(callsAtAbort);
  });
});

describe('waitFor fake timers isolation between tests', () => {
  test('previous test abandoned waitFor is stopped before the next test', async () => {
    jest.useFakeTimers();
    const expectation = jest.fn(() => {
      throw new Error('never ready');
    });

    // Intentionally fire-and-forget: the test ends while this waitFor is still looping.
    const leakedWaitFor = waitFor(expectation, { timeout: 10_000, interval: 50 });
    // eslint-disable-next-line promise/prefer-await-to-then
    leakedWaitFor.catch(() => {
      // The auto cleanup aborts it with "waitFor was aborted by cleanup".
    });

    await pumpRealTicks(6);
    expect(expectation).toHaveBeenCalled();
  });

  test('next test effect timer is scheduled at 50ms and is not burned by the leaked waitFor', async () => {
    const effectTimer = jest.fn();

    function EffectTimerComponent() {
      React.useEffect(() => {
        const timerId = setTimeout(effectTimer, 50);
        return () => clearTimeout(timerId);
      }, []);

      return <View />;
    }

    await render(<EffectTimerComponent />);
    expect(effectTimer).not.toHaveBeenCalled();

    // Yield real event-loop turns: without cleanup the previous waitFor loop keeps
    // advancing the fake clock in 50ms steps and burns this effect timer.
    await pumpRealTicks(20);
    expect(effectTimer).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(50);
    expect(effectTimer).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });
});

describe('waitFor fake timer step precision with async handler', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test('advances one 50ms interval and runs only the handler timer due at 50ms', async () => {
    jest.useFakeTimers();
    const firedTimers: number[] = [];

    function LoginButton() {
      const [status, setStatus] = React.useState('idle');

      const onPress = async () => {
        setStatus('loading');
        await Promise.resolve();
        setTimeout(() => {
          firedTimers.push(50);
          setStatus('welcome-at-50');
        }, 50);
        setTimeout(() => {
          firedTimers.push(100);
          setStatus('later-at-100');
        }, 100);
      };

      return (
        <Pressable onPress={onPress}>
          <Text>{status}</Text>
        </Pressable>
      );
    }

    await render(<LoginButton />);
    await fireEvent.press(screen.getByText('idle'));
    expect(screen.getByText('loading')).toBeOnTheScreen();

    await waitFor(
      () => {
        expect(screen.getByText('welcome-at-50')).toBeOnTheScreen();
      },
      { interval: 50, timeout: 1000 },
    );

    expect(firedTimers).toEqual([50]);
    expect(screen.queryByText('later-at-100')).toBeNull();
  });
});
