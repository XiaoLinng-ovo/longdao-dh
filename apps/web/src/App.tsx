import { BrowserRouter } from 'react-router-dom';
import { AppProviders } from './app/App';
import { PlatformRouter } from './app/router';

export default function App() {
  return <BrowserRouter><AppProviders><PlatformRouter /></AppProviders></BrowserRouter>;
}
