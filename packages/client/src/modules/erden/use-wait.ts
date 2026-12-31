import { useEffect, useState } from 'react';

/** After too many saves: the seconds until the next one can be made, counted down. Zero: now. */
export function useWait() {
    const [until, setUntil] = useState(0);
    const [seconds, setSeconds] = useState(0);
    useEffect(() => {
        if (!until) {
            return;
        }
        const timer = setInterval(() => {
            const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
            setSeconds(left);
            if (!left) {
                setUntil(0);
            }
        }, 1000);
        return () => clearInterval(timer);
    }, [until]);
    const wait = (howLong: number) => {
        setSeconds(howLong);
        setUntil(Date.now() + howLong * 1000);
    };
    return [seconds, wait] as const;
}
