import { useNavigate } from 'react-router-dom';

/** Back to the page this one was opened from, or home for one opened by its address. */
export function useGoBack(): () => void {
  const navigate = useNavigate();
  return () => {
    // The router numbers the entries it has drawn: the first has nothing of Orbit's behind it.
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate('/', { replace: true });
  };
}
