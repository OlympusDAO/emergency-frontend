import { useEffect, useRef } from "react";

/** Ref to the value of the last render, for code that continues after an `await`. */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}
