import React, { createContext, useContext, useState, useEffect } from 'react';
import i18n from '../i18n/index.js';
const AccessibilityContext = createContext(null);

export const AccessibilityProvider = ({ children }) => {
  // Font Size: 'small', 'normal', 'large'
  const [fontSize, setFontSize] = useState(() => {
    return localStorage.getItem('civicreflex_font_size') || 'normal';
  });

  // High Contrast: boolean
  const [highContrast, setHighContrast] = useState(() => {
    return localStorage.getItem('civicreflex_high_contrast') === 'true';
  });
  const [simpleMode, setSimpleMode] = useState(() => localStorage.getItem('civicreflex_simple_mode') === 'true');
  useEffect(() => {
    document.documentElement.classList.toggle('simple-mode', simpleMode);
    document.documentElement.setAttribute('data-simple-mode', String(simpleMode));
    localStorage.setItem('civicreflex_simple_mode', String(simpleMode));
  }, [simpleMode]);
  // Language: 'en', 'hi', 'ta', 'te', 'bn', 'mr'
  const [language, setLanguage] = useState(() => {
    return localStorage.getItem('civicreflex_language') || 'en';
  });

  // Apply font size attribute to html root
  useEffect(() => {
    document.documentElement.setAttribute('data-font-size', fontSize);
    localStorage.setItem('civicreflex_font_size', fontSize);
  }, [fontSize]);

  // Apply high contrast class to html root
  useEffect(() => {
    if (highContrast) {
      document.documentElement.classList.add('high-contrast');
    } else {
      document.documentElement.classList.remove('high-contrast');
    }
    localStorage.setItem('civicreflex_high_contrast', String(highContrast));
  }, [highContrast]);

  // Persist language selection
  // Persist language selection and apply it to translations
useEffect(() => {
  localStorage.setItem('civicreflex_language', language);
  i18n.changeLanguage(language);
}, [language]);

  const handleSetFontSize = (size) => {
    if (['small', 'normal', 'large'].includes(size)) {
      setFontSize(size);
    }
  };

  const toggleHighContrast = () => {
    setHighContrast((prev) => !prev);
  };
  const toggleSimpleMode = () => {
  setSimpleMode((prev) => !prev);
};

  const changeLanguage = (langCode) => {
    setLanguage(langCode);
  };

  return (
    <AccessibilityContext.Provider
      value={{
        fontSize,
        setFontSize: handleSetFontSize,
        highContrast,
        toggleHighContrast,
        simpleMode,
        setSimpleMode,
        toggleSimpleMode,
        language,
        changeLanguage
      }}
    >
      {children}
    </AccessibilityContext.Provider>
  );
};

export const useAccessibility = () => {
  const context = useContext(AccessibilityContext);
  if (!context) {
    throw new Error('useAccessibility must be used within an AccessibilityProvider');
  }
  return context;
};

