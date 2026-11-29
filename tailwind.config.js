import forms from "@tailwindcss/forms";

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        "light-primary": "#B40705",
        "light-on-primary": "#FFFFFF",
        "light-primary-container": "#D92B1E",
        "light-surface": "#F7F5F2",
        "light-surface-container-lowest": "#FFFFFF",
        "light-surface-container-low": "#F1EEE9",
        "light-surface-container": "#EAE6DF",
        "light-on-surface": "#141414",
        "light-on-surface-variant": "#57534E",
        "light-outline": "#78716C",
        "light-outline-variant": "#DEDAD3",
        "light-inverse-surface": "#141414",
        "light-inverse-on-surface": "#F7F5F2",
      },
      borderRadius: {
        sm: "4px",
        DEFAULT: "8px",
        md: "12px",
        lg: "16px",
        full: "9999px",
      },
      spacing: {
        "gutter-xs": "4px",
        "gutter-sm": "8px",
        "gutter-md": "16px",
        "gutter-lg": "24px",
        "gutter-xl": "32px",
        section: "48px",
        "page-margin": "24px",
      },
      fontFamily: {
        display: ['"Alata"', "sans-serif"],
        headline: ['"Alata"', "sans-serif"],
        title: ['"Instrument Sans"', "sans-serif"],
        body: ['"Instrument Sans"', "sans-serif"],
        label: ['"Instrument Sans"', "sans-serif"],
        mono: ['"Source Code Pro"', "monospace"],
      },
      fontSize: {
        "display-lg": ["44px", { lineHeight: "48px", letterSpacing: "-0.75px", fontWeight: "400" }],
        "display-lg-mobile": ["30px", { lineHeight: "34px", letterSpacing: "-0.5px", fontWeight: "400" }],
        "headline-md": ["22px", { lineHeight: "28px", letterSpacing: "-0.2px", fontWeight: "400" }],
        "title-md": ["15px", { lineHeight: "20px", letterSpacing: "0px", fontWeight: "600" }],
        "title-sm": ["13px", { lineHeight: "18px", letterSpacing: "0px", fontWeight: "600" }],
        "body-lg": ["16px", { lineHeight: "24px", letterSpacing: "0px", fontWeight: "400" }],
        "body-md": ["14px", { lineHeight: "20px", letterSpacing: "0px", fontWeight: "400" }],
        "body-sm": ["12px", { lineHeight: "16px", letterSpacing: "0.1px", fontWeight: "400" }],
        "label-lg": ["14px", { lineHeight: "20px", letterSpacing: "0.1px", fontWeight: "600" }],
        "label-md": ["12px", { lineHeight: "16px", letterSpacing: "0.2px", fontWeight: "600" }],
        "label-sm": ["11px", { lineHeight: "14px", letterSpacing: "0.3px", fontWeight: "600" }],
        "mono-md": ["13px", { lineHeight: "18px", letterSpacing: "0px", fontWeight: "500" }],
        "mono-sm": ["11px", { lineHeight: "14px", letterSpacing: "0.2px", fontWeight: "500" }],
      },
      transitionDuration: {
        "state-change": "120ms",
        "cover-hover": "200ms",
      },
      transitionTimingFunction: {
        "state-change": "ease-out",
        "cover-hover": "cubic-bezier(0.2, 0, 0, 1)",
      },
    },
  },
  plugins: [forms],
};