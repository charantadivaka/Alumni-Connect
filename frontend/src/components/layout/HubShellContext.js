import { createContext } from 'react';

/**
 * Provided by multi-tab Hub shells so embedded sub-pages skip mounting a second Sidebar.
 */
export const HubShellContext = createContext(false);
